import { openDb } from '../server/db.js';

export function quoteIdentifier(identifier) {
  return `"${String(identifier).replaceAll('"', '""')}"`;
}

export function openSchemaDatabase() {
  return openDb(':memory:', { forceSqlite: true });
}

export async function createPostgresSchema(client, sqlite, { temporary = false } = {}) {
  const definitions = sqlite.prepare(`
    SELECT type, name, sql
    FROM sqlite_master
    WHERE type IN ('table', 'index') AND sql IS NOT NULL
    ORDER BY rowid
  `).all();

  const tableOrder = getForeignKeyOrder(sqlite, getSqliteTables(sqlite));
  definitions.sort((a, b) => {
    if (a.type !== b.type) return a.type === 'table' ? -1 : 1;
    return a.type === 'table' ? tableOrder.indexOf(a.name) - tableOrder.indexOf(b.name) : 0;
  });
  for (const definition of definitions) {
    let sql = definition.sql
      .replace(/\bINTEGER\s+PRIMARY\s+KEY(?:\s+AUTOINCREMENT)?\b/gi, 'SERIAL PRIMARY KEY')
      .replace(/\bREAL\b/gi, 'DOUBLE PRECISION')
      .replace(/\s+COLLATE\s+NOCASE\b/gi, '')
      .replace(/\(\s*datetime\(\s*'now'(?:\s*,\s*'localtime')?\s*\)\s*\)/gi, "(to_char(CURRENT_TIMESTAMP AT TIME ZONE 'UTC', 'YYYY-MM-DD HH24:MI:SS'))")
      .replace(/\bCREATE\s+TABLE\b/i, temporary ? 'CREATE TEMP TABLE' : 'CREATE TABLE IF NOT EXISTS')
      .replace(/\bCREATE\s+(UNIQUE\s+)?INDEX\b/i, (_, unique) => `CREATE ${unique || ''}INDEX IF NOT EXISTS`);
    await client.query(sql);
  }

  for (const table of sqlite.prepare(`
    SELECT name, sql FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'
  `).all()) {
    // Normalize future timestamp defaults without rewriting existing values.
    const info = sqlite.prepare(`PRAGMA table_info(${quoteIdentifier(table.name)})`).all();
    for (const column of info) {
      if (/datetime\(\s*'now'/i.test(column.dflt_value || '')) {
        await client.query(`ALTER TABLE ${quoteIdentifier(table.name)} ALTER COLUMN ${quoteIdentifier(column.name)} SET DEFAULT (to_char(CURRENT_TIMESTAMP AT TIME ZONE 'UTC', 'YYYY-MM-DD HH24:MI:SS'))`);
      }
    }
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
