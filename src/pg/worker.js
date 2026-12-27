const { workerData } = require('node:worker_threads');
const fs = require('node:fs');
const { Client, types } = require('pg');

types.setTypeParser(20, Number);
types.setTypeParser(1700, Number);

const { url, schema, port, signal, caPath } = workerData;
const local = ['localhost', '127.0.0.1'].includes(new URL(url).hostname);
const ssl = local ? false : caPath ? { ca: fs.readFileSync(caPath, 'utf8') } : { rejectUnauthorized: false };

let client = null;
let identity = new Set();
let inTransaction = false;

async function connect() {
  const next = new Client({ connectionString: url, ssl, connectionTimeoutMillis: 15000, keepAlive: true });
  next.on('error', () => { client = null; });
  await next.connect();
  await next.query(`SET search_path TO ${schema}`);
  client = next;
  await bootstrap();
}

async function bootstrap() {
  const found = await client.query('SELECT to_regclass($1) AS name', [`${schema}.settings`]);
  if (!found.rows[0].name) {
    const sql = fs.readFileSync(require('node:path').join(__dirname, '../../db/supabase.sql'), 'utf8');
    await client.query(`BEGIN; ${sql.replace(/\bsalon\./g, `${schema}.`).replace('CREATE SCHEMA salon;', `CREATE SCHEMA IF NOT EXISTS ${schema};`)} COMMIT;`);
  }
  const rows = await client.query(
    "SELECT table_name FROM information_schema.columns WHERE table_schema = $1 AND column_name = 'id' AND is_identity = 'YES'",
    [schema],
  );
  identity = new Set(rows.rows.map((r) => r.table_name));
}

function numbered(sql) {
  let index = 0;
  return sql.replace(/'(?:[^']|'')*'|\?/g, (part) => (part === '?' ? `$${++index}` : part));
}

async function run({ sql, params }) {
  if (sql === null) {
    await client?.end();
    client = null;
    setImmediate(() => port.close());
    return { rows: [], changes: 0 };
  }
  if (!client) {
    if (inTransaction) {
      inTransaction = false;
      if (!/^\s*ROLLBACK/i.test(sql)) throw new Error('DATABASE_CONNECTION_LOST');
      return { rows: [], changes: 0 };
    }
    await connect();
  }
  if (/^\s*BEGIN/i.test(sql)) {
    await client.query('BEGIN');
    inTransaction = true;
    await client.query('SELECT pg_advisory_xact_lock(hashtext($1))', [schema]);
    return { rows: [], changes: 0 };
  }
  const insert = /^\s*INSERT\s+INTO\s+(\w+)\s*\(([^)]*)\)/i.exec(sql);
  const hasIdentity = insert && identity.has(insert[1]);
  const explicitId = hasIdentity && insert[2].split(',').some((c) => c.trim() === 'id');
  let text = numbered(sql);
  if (hasIdentity && !explicitId && !/\bRETURNING\b/i.test(text)) text += ' RETURNING id';
  const result = await client.query(text, params);
  if (/^\s*(COMMIT|ROLLBACK)/i.test(sql)) inTransaction = false;
  if (explicitId && result.rowCount) {
    await client.query(`SELECT setval(pg_get_serial_sequence('${schema}.${insert[1]}', 'id'), GREATEST(MAX(id), 1)) FROM ${schema}.${insert[1]}`);
  }
  return {
    rows: result.rows || [],
    changes: result.rowCount || 0,
    lastInsertRowid: hasIdentity && !explicitId ? result.rows[0]?.id : undefined,
  };
}

port.on('message', async (message) => {
  let reply;
  try {
    reply = { value: await run(message) };
  } catch (err) {
    reply = { error: { message: err.message, code: err.code } };
  }
  port.postMessage(reply);
  Atomics.add(signal, 0, 1);
  Atomics.notify(signal, 0);
});
