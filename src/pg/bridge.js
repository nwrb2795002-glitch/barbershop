const { Worker, MessageChannel, receiveMessageOnPort } = require('node:worker_threads');
const path = require('node:path');

function openPostgres(url, schema, caPath = '') {
  if (!/^[a-z_][a-z0-9_]*$/.test(schema)) throw new Error('INVALID_SCHEMA_NAME');
  const signal = new Int32Array(new SharedArrayBuffer(4));
  const { port1, port2 } = new MessageChannel();
  const worker = new Worker(path.join(__dirname, 'worker.js'), {
    workerData: { url, schema, caPath, signal, port: port2 },
    transferList: [port2],
  });
  worker.unref();

  let version = 0;

  function call(sql, params = []) {
    // Sessions and rate limits are not part of the cached state.
    if (sql && !/^\s*(SELECT|BEGIN|ROLLBACK)|\b(rate_limits|sessions)\b/i.test(sql)) version++;
    const seen = Atomics.load(signal, 0);
    port1.postMessage({ sql, params: params.map((p) => (p === undefined ? null : p)) });
    if (Atomics.wait(signal, 0, seen, 30000) === 'timed-out') throw new Error('DATABASE_TIMEOUT');
    const { value, error } = receiveMessageOnPort(port1).message;
    if (error) throw Object.assign(new Error(error.message), { code: error.code });
    return value;
  }

  return {
    version: () => version,
    exec: (sql) => { call(sql); },
    prepare: (sql) => ({
      get: (...params) => call(sql, params).rows[0],
      all: (...params) => call(sql, params).rows,
      run: (...params) => call(sql, params),
    }),
    close: () => {
      call(null);
      port1.close();
    },
  };
}

module.exports = { openPostgres };
