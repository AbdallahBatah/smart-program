import { DatabaseSync } from 'node:sqlite';
import { readFileSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));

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
      db.exec('PRAGMA user_version = 1');
      db.exec('COMMIT');
    } catch (err) {
      db.exec('ROLLBACK');
      throw err;
    }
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
