import { DatabaseSync } from 'node:sqlite';
import { readFileSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));

const SCHEMA_VERSION = 2;

// الإصدار 2: المورد اختياري في المادة، وعلامة «وحدة التجزئة غير محددة».
// SQLite لا يزيل NOT NULL مباشرة، فيُعاد بناء جدول المواد مع نسخ بياناته.
function migrateToV2(db) {
  const { sql } = db.prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'items'").get();
  const createNew = sql
    .replace(/CREATE TABLE "?items"?/, 'CREATE TABLE items_new')
    .replace(/supplier_id(\s+)INTEGER NOT NULL REFERENCES/, 'supplier_id$1INTEGER REFERENCES')
    .replace(/\)\s*$/, ', retail_unit_unknown INTEGER NOT NULL DEFAULT 0)');
  db.exec('PRAGMA foreign_keys = OFF');
  db.exec('BEGIN');
  try {
    db.exec(createNew);
    db.exec('INSERT INTO items_new SELECT *, 0 FROM items');
    db.exec('DROP TABLE items');
    db.exec('ALTER TABLE items_new RENAME TO items');
    db.exec('CREATE INDEX idx_items_name ON items(name COLLATE NOCASE)');
    db.exec('CREATE INDEX idx_items_scientific ON items(scientific_id)');
    db.exec('PRAGMA user_version = 2');
    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  } finally {
    db.exec('PRAGMA foreign_keys = ON');
  }
}

// يفتح قاعدة البيانات وينشئ الجداول عند أول تشغيل.
export function openDb(path = process.env.DB_PATH || join(here, '..', 'data', 'pharmacy.db')) {
  if (path !== ':memory:') mkdirSync(dirname(path), { recursive: true });
  const db = new DatabaseSync(path);
  db.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON;');

  const { user_version } = db.prepare('PRAGMA user_version').get();
  if (user_version === 0) {
    db.exec('BEGIN');
    try {
      db.exec(readFileSync(join(here, 'schema.sql'), 'utf8'));
      db.exec(`PRAGMA user_version = ${SCHEMA_VERSION}`);
      db.exec('COMMIT');
    } catch (err) {
      db.exec('ROLLBACK');
      throw err;
    }
  } else if (user_version === 1) {
    migrateToV2(db);
  }
  return db;
}

// ينفّذ الدالة داخل معاملة واحدة ويتراجع عند أي خطأ.
export function tx(db, fn) {
  db.exec('BEGIN IMMEDIATE');
  try {
    const result = fn();
    db.exec('COMMIT');
    return result;
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
}

export function getSetting(db, key, fallback = null) {
  const row = db.prepare('SELECT value FROM settings WHERE key = ?').get(key);
  return row ? row.value : fallback;
}

export function setSetting(db, key, value) {
  db.prepare(
    'INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value'
  ).run(key, String(value));
}

export function audit(db, { user = null, entity, entityId = null, action, before = null, after = null }) {
  db.prepare(
    'INSERT INTO audit_log (user_name, entity, entity_id, action, before_json, after_json) VALUES (?, ?, ?, ?, ?, ?)'
  ).run(
    user,
    entity,
    entityId,
    action,
    before ? JSON.stringify(before) : null,
    after ? JSON.stringify(after) : null
  );
}
