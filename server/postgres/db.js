import { Worker, MessageChannel, receiveMessageOnPort } from 'node:worker_threads';
import { translateSql } from './sql.js';

// Preserve the application's synchronous, atomic transaction contract while
// the PostgreSQL socket runs independently. Never hold a transaction across
// await points. Failure to connect is fatal; there is no SQLite fallback.
export function openPostgres(connectionString, { isolatedTest = false } = {}) {
  if (isolatedTest && (!process.env.NODE_TEST_CONTEXT || process.env.REPLIT_DEPLOYMENT)) {
    throw new Error('Temporary PostgreSQL fixtures are only allowed under the Node test runner.');
  }
  const { port1, port2 } = new MessageChannel();
  const signal = new SharedArrayBuffer(4);
  const state = new Int32Array(signal);
  const worker = new Worker(new URL('./worker.js', import.meta.url), {
    workerData: { port: port2, signal, connectionString, isolatedTest },
    transferList: [port2],
    execArgv: process.execArgv.filter((arg) => !arg.startsWith('--input-type')),
  });
  let closed = false;
  function receive() {
    if (Atomics.wait(state, 0, 0, 30000) === 'timed-out') {
      close();
      throw new Error('PostgreSQL timed out; connection closed. Retry the request.');
    }
    const packet = receiveMessageOnPort(port1)?.message;
    if (!packet?.ok) {
      const error = new Error(packet?.message || 'PostgreSQL worker stopped unexpectedly.');
      error.code = packet?.code;
      throw error;
    }
    return packet;
  }
  function close() {
    if (closed) return;
    closed = true;
    port1.close();
    worker.terminate();
  }
  try { receive(); } catch (error) { close(); throw error; }
  worker.unref();
  port1.unref();
  function query(sql, args, mode) {
    if (closed) throw new Error('PostgreSQL connection is closed.');
    const translated = translateSql(sql, args);
    Atomics.store(state, 0, 0);
    port1.postMessage({ ...translated, mode });
    return receive();
  }
  return {
    dialect: 'postgres',
    close,
    exec(sql) { query(sql, [], 'exec'); },
    prepare(sql) {
      return {
        get(...args) { return query(sql, args, 'get').rows[0]; },
        all(...args) { return query(sql, args, 'all').rows; },
        run(...args) {
          const result = query(sql, args, 'run');
          return { changes: result.changes, lastInsertRowid: result.lastInsertRowid };
        },
      };
    },
  };
}
