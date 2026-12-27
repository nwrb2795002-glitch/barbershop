const fs = require('node:fs');
const path = require('node:path');
const readline = require('node:readline');
const { Client } = require('pg');

async function main() {
  const rl = readline.createInterface({ input: process.stdin });
  const lines = rl[Symbol.asyncIterator]();
  const ask = async (q) => {
    process.stdout.write(q);
    return ((await lines.next()).value || '').trim();
  };
  const uri = (await ask('Press Enter (or paste a Session pooler URI): '))
    || 'postgresql://postgres@db.jhrrgaiywbbcjopcazvh.supabase.co:5432/postgres';
  const password = await ask('Database password: ');
  rl.close();

  const match = /^(postgres(?:ql)?:\/\/[^:@/]+)(?::.*)?@([^@]+)$/.exec(uri);
  if (!match || !password) throw new Error('Invalid URI or empty password');
  const url = `${match[1]}:${encodeURIComponent(password)}@${match[2]}`;

  const local = ['localhost', '127.0.0.1'].includes(new URL(url).hostname);
  const client = new Client({
    connectionString: url,
    ssl: local ? false : { rejectUnauthorized: false },
    connectionTimeoutMillis: 15000,
  });
  await client.connect();
  await client.query('SELECT 1');
  await client.end();

  const file = path.join(__dirname, '.env');
  const old = fs.existsSync(file) ? fs.readFileSync(file, 'utf8').split('\n') : [];
  const kept = old.filter((l) => l && !l.startsWith('DATABASE_URL='));
  fs.writeFileSync(file, [...kept, `DATABASE_URL=${url}`, ''].join('\n'));
  console.log('Connected. .env saved. Now run: npm start');
}

main().catch((err) => {
  console.error('Connection failed:', err.message);
  process.exit(1);
});
