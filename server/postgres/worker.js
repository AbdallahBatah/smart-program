import { workerData } from 'node:worker_threads';
import pg from 'pg';
import { createPostgresConnection } from './connection.js';

const { port, signal, connectionString, isolatedTest } = workerData;
const state = new Int32Array(signal);
const numeric = (value) => {
  const n = Number(value);
  if (!Number.isFinite(n) || (Number.isInteger(n) && !Number.isSafeInteger(n))) {
    throw new Error('Database number exceeds the application safe range.');
  }
  return n;
};
pg.types.setTypeParser(20, numeric);
pg.types.setTypeParser(1700, numeric);
const client = createPostgresConnection(() => new pg.Client({
  connectionString, connectionTimeoutMillis: 10000, statement_timeout: 20000,
  keepAlive: true, keepAliveInitialDelayMillis: 10000,
}), { reconnect: !isolatedTest });
function reply(message) {
  port.postMessage(message);
  Atomics.store(state, 0, 1);
  Atomics.notify(state, 0);
}
try {
  await client.connect();
  if (isolatedTest) {
    // TEMP tables disappear with this connection, never enter Publish's
    // persistent schema, and shadow real tables only in this test session.
    const { openSchemaDatabase, createPostgresSchema, getSqliteTables, getForeignKeyOrder, quoteIdentifier } = await import('../../scripts/pg-migrate-common.js');
    const sqlite = openSchemaDatabase();
    try {
      await createPostgresSchema(client, sqlite, { temporary: true });
      for (const table of getForeignKeyOrder(sqlite, getSqliteTables(sqlite))) {
        const columns = sqlite.prepare(`PRAGMA table_info(${quoteIdentifier(table)})`).all().map((row) => row.name);
        for (const row of sqlite.prepare(`SELECT * FROM ${quoteIdentifier(table)}`).all()) {
          await client.query(`INSERT INTO ${quoteIdentifier(table)} (${columns.map(quoteIdentifier).join(', ')}) VALUES (${columns.map((_, i) => `$${i + 1}`).join(', ')})`, columns.map((c) => row[c]));
        }
        if (columns.includes('id')) {
          await client.query(`SELECT setval(pg_get_serial_sequence($1, 'id'), COALESCE(MAX(id), 1), MAX(id) IS NOT NULL) FROM ${quoteIdentifier(table)}`, [table]);
        }
      }
    } finally {
      sqlite.close();
    }
  }
  const columns = await client.query(`
    SELECT table_name FROM information_schema.columns
    WHERE (table_schema = 'public'
      OR table_schema = (SELECT nspname FROM pg_namespace WHERE oid = pg_my_temp_schema()))
      AND column_name = 'id'
  `);
  const idTables = new Set(columns.rows.map((r) => r.table_name));
  const check = await client.query('SELECT max_discount_pct, edit_days FROM users LIMIT 0');
  await client.query('SELECT offline_id, einv_status FROM documents LIMIT 0');
  if (!check) throw new Error('Missing application schema');
  if (process.env.REPLIT_DEPLOYMENT) {
    const imported = await client.query('SELECT EXISTS(SELECT 1 FROM users) AS has_users');
    if (!imported.rows[0].has_users) {
      throw new Error('Production data was not transferred. Publish with the verified development data before switching databases.');
    }
  }
  reply({ ok: true });
  port.on('message', async ({ text, values, mode }) => {
    try {
      const insert = /^\s*INSERT\s+INTO\s+"?([a-z_]+)"?(?=\s|\()/i.exec(text);
      const returning = mode === 'run' && insert && idTables.has(insert[1]) && !/\bRETURNING\b/i.test(text);
      const result = await client.query(returning ? `${text} RETURNING id` : text, values);
      if (text === 'BEGIN') await client.query('SELECT pg_advisory_xact_lock(916243082)');
      reply({ ok: true, rows: result.rows, changes: result.rowCount, lastInsertRowid: returning ? result.rows[0]?.id ?? 0 : 0 });
    } catch (error) {
      reply({ ok: false, code: error.code, message: error.code === '23505' ? 'UNIQUE constraint failed' : `PostgreSQL query failed (${error.code || 'connection'}): ${error.message?.replace(/\n[\s\S]*/, '')}` });
    }
  });
} catch (error) {
  reply({ ok: false, code: error.code, message: `PostgreSQL connection, schema, or imported data unavailable (${error.code || 'configuration'}). Publish the verified development schema AND data before switching production.` });
  await client.end().catch(() => {});
}
