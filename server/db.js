import { currentUserName } from './context.js';
import { DatabaseSync } from 'node:sqlite';
import { readFileSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { openPostgres } from './postgres/db.js';

const here = dirname(fileURLToPath(import.meta.url));

const BASE_VERSION = 2; // إصدار schema.sql
const MIGRATIONS = [[3, '003-documents.sql']];

function runScript(db, sql, version) {
  db.exec('BEGIN');
  try {
    db.exec(sql);
    db.exec(`PRAGMA user_version = ${version}`);
    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
}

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

// الإصدار 4: أنواع مستندات إضافية (مرتجعات، سند إخراج) وأرشيف البرنامج القديم.
// قيد CHECK على نوع المستند لا يُعدَّل في SQLite، فيُعاد بناء جدول المستندات مع نسخ بياناته.
function migrateToV4(db) {
  const { sql } = db.prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'documents'").get();
  const createNew = sql
    .replace(/CREATE TABLE "?documents"?/, 'CREATE TABLE documents_new')
    .replace(/\s*CHECK \(type IN \([^)]*\)\)/, '')
    .replace(/\)\s*$/, ", legacy INTEGER NOT NULL DEFAULT 0, doc_time TEXT, legacy_ref TEXT)");
  db.exec('PRAGMA foreign_keys = OFF');
  db.exec('BEGIN');
  try {
    db.exec(createNew);
    db.exec('INSERT INTO documents_new SELECT *, 0, NULL, NULL FROM documents');
    db.exec('DROP TABLE documents');
    db.exec('ALTER TABLE documents_new RENAME TO documents');
    db.exec('CREATE INDEX idx_documents_type_date ON documents(type, doc_date)');
    // منع تكرار رقم فاتورة المورد يسري على فواتير النظام الجديد فقط، لا على الأرشيف.
    db.exec(`CREATE UNIQUE INDEX idx_documents_supplier_ref ON documents(supplier_id, ref_no)
             WHERE type = 'purchase' AND ref_no IS NOT NULL AND status = 'posted' AND legacy = 0`);
    db.exec('PRAGMA user_version = 4');
    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  } finally {
    db.exec('PRAGMA foreign_keys = ON');
  }
}

// يفتح قاعدة البيانات وينشئ الجداول عند أول تشغيل.
export function openDb(path = process.env.DB_PATH || join(here, '..', 'data', 'pharmacy.db'), options = {}) {
  if (path === ':memory:' && !options.forceSqlite && process.env.PG_TEST === '1' && process.env.NODE_TEST_CONTEXT && !process.env.REPLIT_DEPLOYMENT) {
    return openPostgres(process.env.DATABASE_URL, { isolatedTest: true });
  }
  // An explicitly selected SQLite path is retained for isolated tests/import
  // tools. Normal app startup always uses the managed PostgreSQL connection.
  if (arguments.length === 0 && process.env.DATABASE_URL) return openPostgres(process.env.DATABASE_URL);
  if (arguments.length === 0 && (process.env.REPLIT_DEPLOYMENT || process.env.REPL_ID)) {
    throw new Error('DATABASE_URL is required in production; refusing temporary SQLite storage.');
  }
  if (path !== ':memory:') mkdirSync(dirname(path), { recursive: true });
  const db = new DatabaseSync(path);
  Object.defineProperty(db, 'dialect', { value: 'sqlite' });
  db.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON;');

  const version = () => db.prepare('PRAGMA user_version').get().user_version;
  if (version() === 0) {
    runScript(db, readFileSync(join(here, 'schema.sql'), 'utf8'), BASE_VERSION);
  } else if (version() === 1) {
    migrateToV2(db);
  }
  // ترقيات لاحقة: ملف لكل إصدار في مجلد migrations.
  for (const [target, file] of MIGRATIONS) {
    if (version() < target) runScript(db, readFileSync(join(here, 'migrations', file), 'utf8'), target);
  }
  if (version() < 4) migrateToV4(db);
  if (version() < 5) runScript(db, readFileSync(join(here, 'migrations', '005-vouchers.sql'), 'utf8'), 5);
  if (version() < 6) runScript(db, readFileSync(join(here, 'migrations', '006-cash.sql'), 'utf8'), 6);
  if (version() < 7) runScript(db, readFileSync(join(here, 'migrations', '007-users.sql'), 'utf8'), 7);
  if (version() < 8) runScript(db, readFileSync(join(here, 'migrations', '008-accounts.sql'), 'utf8'), 8);
  if (version() < 9) runScript(db, readFileSync(join(here, 'migrations', '009-insurance.sql'), 'utf8'), 9);
  if (version() < 10) runScript(db, readFileSync(join(here, 'migrations', '010-accounting.sql'), 'utf8'), 10);
  if (version() < 11) runScript(db, readFileSync(join(here, 'migrations', '011-jofotara.sql'), 'utf8'), 11);
  if (version() < 12) runScript(db, readFileSync(join(here, 'migrations', '012-user-limits.sql'), 'utf8'), 12);
  if (version() < 13) runScript(db, readFileSync(join(here, 'migrations', '013-loyalty.sql'), 'utf8'), 13);
  if (version() < 14) runScript(db, readFileSync(join(here, 'migrations', '014-offline.sql'), 'utf8'), 14);
  if (version() < 15) runScript(db, readFileSync(join(here, 'migrations', '015-session-hash.sql'), 'utf8'), 15);
  if (version() < 16) runScript(db, readFileSync(join(here, 'migrations', '016-parties.sql'), 'utf8'), 16);
  if (version() < 17) runScript(db, readFileSync(join(here, 'migrations', '017-sales-delete.sql'), 'utf8'), 17);
  if (version() < 18) runScript(db, readFileSync(join(here, 'migrations', '018-price-edit.sql'), 'utf8'), 18);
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

export function audit(db, { user = currentUserName(), entity, entityId = null, action, before = null, after = null }) {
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
