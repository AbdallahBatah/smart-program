import pg from 'pg';
import { openSchemaDatabase, createPostgresSchema } from './pg-migrate-common.js';

if (!process.env.DATABASE_URL) throw new Error('DATABASE_URL is required.');
if (process.env.REPLIT_DEPLOYMENT) throw new Error('This setup script is development-only.');

const client = new pg.Client({ connectionString: process.env.DATABASE_URL });
const sqlite = openSchemaDatabase();
try {
  await client.connect();
  const existing = await client.query(`
    SELECT tablename FROM pg_tables
    WHERE schemaname = 'public' AND tablename NOT LIKE 'pg_%'
  `);
  if (existing.rows.length) {
    throw new Error('The development database already has tables; refusing to change its schema.');
  }
  await createPostgresSchema(client, sqlite);
  const result = await client.query(`
    SELECT COUNT(*)::int AS count FROM pg_tables
    WHERE schemaname = 'public' AND tablename NOT LIKE 'pg_%'
  `);
  console.log(`Created ${result.rows[0].count} development tables from the application schema.`);
} finally {
  sqlite.close();
  await client.end().catch(() => {});
}
