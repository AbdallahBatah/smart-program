import { DatabaseSync } from 'node:sqlite';
import pg from 'pg';
import { getForeignKeyOrder, getSqliteTables, quoteIdentifier } from './pg-migrate-common.js';

if (!process.env.DATABASE_URL) throw new Error('DATABASE_URL is required.');
if (process.env.REPLIT_DEPLOYMENT) throw new Error('This import script is development-only.');
const sourcePath = process.argv[2];
if (!sourcePath) throw new Error('Usage: node scripts/import-sqlite-to-postgres.js <sqlite-backup.db>');

const sqlite = new DatabaseSync(sourcePath, { readOnly: true });
sqlite.exec('PRAGMA query_only = ON');
const client = new pg.Client({ connectionString: process.env.DATABASE_URL });

try {
  await client.connect();
  const tables = getSqliteTables(sqlite);
  const targetTables = await client.query(`
    SELECT tablename FROM pg_tables
    WHERE schemaname = 'public' AND tablename NOT LIKE 'pg_%'
  `);
  const targetNames = new Set(targetTables.rows.map((row) => row.tablename));
  for (const table of tables) {
    if (!targetNames.has(table)) throw new Error(`Target table is missing: ${table}`);
    const result = await client.query(`SELECT COUNT(*)::int AS count FROM ${quoteIdentifier(table)}`);
    if (result.rows[0].count !== 0) throw new Error(`Target table is not empty: ${table}; import cancelled.`);
  }

  const order = getForeignKeyOrder(sqlite, tables);
  await client.query('BEGIN');
  const imported = {};
  for (const table of order) {
    const columns = sqlite.prepare(`PRAGMA table_info(${quoteIdentifier(table)})`).all().map((row) => row.name);
    const count = sqlite.prepare(`SELECT COUNT(*) AS count FROM ${quoteIdentifier(table)}`).get().count;
    imported[table] = count;
    if (!count) continue;

    const columnSql = columns.map(quoteIdentifier).join(', ');
    const chunkSize = Math.max(1, Math.floor(50000 / columns.length));
    for (let offset = 0; offset < count; offset += chunkSize) {
      const rows = sqlite.prepare(`
        SELECT * FROM ${quoteIdentifier(table)} ORDER BY rowid LIMIT ? OFFSET ?
      `).all(chunkSize, offset);
      const values = [];
      const tuples = rows.map((row, rowIndex) => {
        const placeholders = columns.map((column, columnIndex) => {
          values.push(row[column] ?? null);
          return `$${rowIndex * columns.length + columnIndex + 1}`;
        });
        return `(${placeholders.join(', ')})`;
      });
      await client.query(
        `INSERT INTO ${quoteIdentifier(table)} (${columnSql}) VALUES ${tuples.join(', ')}`,
        values,
      );
    }
  }

  for (const table of tables) {
    const info = sqlite.prepare(`PRAGMA table_info(${quoteIdentifier(table)})`).all();
    const id = info.find((column) => column.name === 'id' && column.pk === 1);
    if (!id) continue;
    await client.query(
      `SELECT setval(pg_get_serial_sequence($1, 'id'), COALESCE(MAX(id), 1), MAX(id) IS NOT NULL) FROM ${quoteIdentifier(table)}`,
      [table],
    );
  }
  const verified = {};
  for (const table of tables) {
    const result = await client.query(`SELECT COUNT(*)::int AS count FROM ${quoteIdentifier(table)}`);
    verified[table] = result.rows[0].count;
    if (verified[table] !== imported[table]) {
      throw new Error(`Count mismatch for ${table}: source ${imported[table]}, target ${verified[table]}`);
    }
  }
  await client.query('COMMIT');
  console.log(JSON.stringify({ tableCount: tables.length, imported, verified }, null, 2));
} catch (error) {
  await client.query('ROLLBACK').catch(() => {});
  throw new Error(error.code ? `Import rolled back (PostgreSQL ${error.code}); no source data was modified.` : error.message);
} finally {
  sqlite.close();
  await client.end().catch(() => {});
}
