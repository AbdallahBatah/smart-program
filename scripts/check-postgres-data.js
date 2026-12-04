import { DatabaseSync } from 'node:sqlite';
import { createHash } from 'node:crypto';
import pg from 'pg';
import { getSqliteTables, quoteIdentifier } from './pg-migrate-common.js';

if (!process.env.DATABASE_URL) throw new Error('DATABASE_URL is required.');
if (process.env.REPLIT_DEPLOYMENT) throw new Error('This check is development-only.');
if (!process.argv[2]) throw new Error('Specify the original SQLite backup.');
const sqlite = new DatabaseSync(process.argv[2], { readOnly: true });
const client = new pg.Client({ connectionString: process.env.DATABASE_URL });
const digest = (rows, columns) => {
  const hashes = rows.map((row) => createHash('sha256')
    .update(JSON.stringify(columns.map((column) => row[column] ?? null))).digest('hex')).sort();
  return createHash('sha256').update(hashes.join('\n')).digest('hex');
};
try {
  await client.connect();
  await client.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
  const results = [];
  for (const table of getSqliteTables(sqlite)) {
    const columns = sqlite.prepare(`PRAGMA table_info(${quoteIdentifier(table)})`).all().map((row) => row.name);
    const source = sqlite.prepare(`SELECT * FROM ${quoteIdentifier(table)}`).all();
    const target = (await client.query(`SELECT * FROM ${quoteIdentifier(table)}`)).rows;
    const matches = source.length === target.length && digest(source, columns) === digest(target, columns);
    results.push({ table, sourceRows: source.length, targetRows: target.length, matches });
  }
  await client.query('COMMIT');
  console.log(JSON.stringify({ allValuesMatch: results.every((row) => row.matches), tables: results }, null, 2));
  if (results.some((row) => !row.matches)) process.exitCode = 1;
} finally {
  sqlite.close();
  await client.end().catch(() => {});
}
