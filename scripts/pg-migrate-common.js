import { DatabaseSync } from 'node:sqlite';
import { openDb } from '../server/db.js';

export function quoteIdentifier(identifier) {
  return `"${String(identifier).replaceAll('"', '""')}"`;
}

export function openSchemaDatabase() {
  return openDb(':memory:');
}

export async function createPostgresSchema(client, sqlite) {
  const definitions = sqlite.prepare(`
    SELECT type, name, sql
    FROM sqlite_master
    WHERE type IN ('table', 'index') AND sql IS NOT NULL
    ORDER BY rowid
  `).all();

  for (const definition of definitions) {
    let sql = definition.sql
      .replace(/\bINTEGER\s+PRIMARY\s+KEY(?:\s+AUTOINCREMENT)?\b/gi, 'SERIAL PRIMARY KEY')
      .replace(/\bREAL\b/gi, 'DOUBLE PRECISION')
      .replace(/\s+COLLATE\s+NOCASE\b/gi, '')
      .replace(/\(\s*datetime\(\s*'now'(?:\s*,\s*'localtime')?\s*\)\s*\)/gi, 'CURRENT_TIMESTAMP::text')
      .replace(/\bCREATE\s+(UNIQUE\s+)?INDEX\b/i, (_, unique) => `CREATE ${unique || ''}INDEX IF NOT EXISTS`);
    await client.query(sql);
  }

  for (const table of sqlite.prepare(`
    SELECT name, sql FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'
  `).all()) {
    const uniqueIndexes = sqlite.prepare(`PRAGMA index_list(${quoteIdentifier(table.name)})`).all()
      .filter((index) => index.unique && index.origin === 'u');
    for (const index of uniqueIndexes) {
      const columns = sqlite.prepare(`PRAGMA index_info(${quoteIdentifier(index.name)})`).all();
      if (columns.length !== 1) continue;
      const column = columns[0].name;
      const declaration = new RegExp(`\\b${column}\\b[^,\\n]*\\bCOLLATE\\s+NOCASE\\b`, 'i');
      if (!declaration.test(table.sql)) continue;
      const indexName = `idx_pg_nocase_${table.name}_${column}`;
      await client.query(`CREATE UNIQUE INDEX IF NOT EXISTS ${quoteIdentifier(indexName)} ON ${quoteIdentifier(table.name)} (LOWER(${quoteIdentifier(column)}))`);
    }
  }
}

export function getSqliteTables(db) {
  return db.prepare(`
    SELECT name FROM sqlite_master
    WHERE type = 'table' AND name NOT LIKE 'sqlite_%'
    ORDER BY rowid
  `).all().map((row) => row.name);
}

export function getForeignKeyOrder(db, tables) {
  const dependencies = new Map(tables.map((name) => [name, new Set()]));
  for (const table of tables) {
    for (const fk of db.prepare(`PRAGMA foreign_key_list(${quoteIdentifier(table)})`).all()) {
      if (dependencies.has(table) && dependencies.has(fk.table) && fk.table !== table) {
        dependencies.get(table).add(fk.table);
      }
    }
  }

  const ordered = [];
  const remaining = new Set(tables);
  while (remaining.size) {
    const ready = [...remaining].filter((table) => [...dependencies.get(table)].every((dependency) => !remaining.has(dependency)));
    if (!ready.length) {
      throw new Error(`Foreign-key cycle prevents a safe import order: ${[...remaining].join(', ')}`);
    }
    for (const table of ready) {
      ordered.push(table);
      remaining.delete(table);
    }
  }
  return ordered;
}
