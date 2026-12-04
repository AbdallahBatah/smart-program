-- كل المبالغ بالفلس (1 دينار = 1000 فلس) كأعداد صحيحة لتجنب أخطاء الكسور.

CREATE TABLE settings (
  key   TEXT PRIMARY KEY,
  value TEXT NOT NULL
);

-- فئات الضريبة مع قاعدة اقتراح سعر البيع لكل فئة.
-- method: multiply = التكلفة × (1+الضريبة) × (1+الربح)
--         add      = التكلفة × (1 + الضريبة + الربح)
--         none     = بدون اقتراح، السعر يدوي
CREATE TABLE tax_rates (
  id            INTEGER PRIMARY KEY,
  name          TEXT NOT NULL,
  rate_pct      REAL NOT NULL,
  margin_pct    REAL NOT NULL DEFAULT 0,
  price_method  TEXT NOT NULL DEFAULT 'none' CHECK (price_method IN ('multiply','add','none'))
);

CREATE TABLE categories (
  id   INTEGER PRIMARY KEY,
  name TEXT NOT NULL UNIQUE
);

CREATE TABLE shelves (
  id   INTEGER PRIMARY KEY,
  name TEXT NOT NULL UNIQUE
);

CREATE TABLE scientific_names (
  id   INTEGER PRIMARY KEY,
  name TEXT NOT NULL UNIQUE COLLATE NOCASE
);

CREATE TABLE suppliers (
  id         INTEGER PRIMARY KEY,
  name       TEXT NOT NULL UNIQUE,
  phone      TEXT,
  notes      TEXT,
  is_active  INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE items (
  id               INTEGER PRIMARY KEY,
  code             TEXT NOT NULL UNIQUE,          -- الكود الداخلي (يولّده النظام)
  name             TEXT NOT NULL,
  scientific_id    INTEGER REFERENCES scientific_names(id),
  category_id      INTEGER REFERENCES categories(id),
  shelf_id         INTEGER REFERENCES shelves(id),
  supplier_id      INTEGER REFERENCES suppliers(id),
  tax_id           INTEGER NOT NULL REFERENCES tax_rates(id),
  cost_fils        INTEGER NOT NULL DEFAULT 0,    -- آخر تكلفة للعلبة قبل الضريبة
  sale_fils        INTEGER NOT NULL,              -- سعر بيع العلبة شامل الضريبة
  strips_per_box   INTEGER NOT NULL DEFAULT 1,
  pills_per_strip  INTEGER NOT NULL DEFAULT 1,
  strip_fils       INTEGER,                       -- سعر بيع الشريط
  pill_fils        INTEGER,                       -- سعر بيع الحبة
  reorder_level    REAL NOT NULL DEFAULT 0,       -- حد الطلب بالعلب
  has_expiry       INTEGER NOT NULL DEFAULT 1,
  is_discountable  INTEGER NOT NULL DEFAULT 1,
  is_controlled    INTEGER NOT NULL DEFAULT 0,    -- دواء مراقب: تنبيه عند البيع
  is_service       INTEGER NOT NULL DEFAULT 0,
  is_active        INTEGER NOT NULL DEFAULT 1,
  commission_pct   REAL NOT NULL DEFAULT 0,
  points           INTEGER NOT NULL DEFAULT 0,
  offer_fils       INTEGER,
  offer_from       TEXT,
  offer_to         TEXT,
  usage_notes      TEXT,
  notes            TEXT,
  created_at       TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at       TEXT NOT NULL DEFAULT (datetime('now')),
  -- 1 = منقولة من البرنامج القديم ووحدة التجزئة غير محددة (شريط أو حبة)
  retail_unit_unknown INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX idx_items_name ON items(name COLLATE NOCASE);
CREATE INDEX idx_items_scientific ON items(scientific_id);

-- للمادة الواحدة أكثر من باركود.
CREATE TABLE item_barcodes (
  id      INTEGER PRIMARY KEY,
  item_id INTEGER NOT NULL REFERENCES items(id) ON DELETE CASCADE,
  barcode TEXT NOT NULL UNIQUE
);
CREATE INDEX idx_barcodes_item ON item_barcodes(item_id);

-- تعديل يدوي على البدائل التلقائية (نفس الاسم العلمي).
-- include = بديل مضاف يدوياً، exclude = بديل تلقائي مستبعد.
CREATE TABLE item_alternatives (
  item_id     INTEGER NOT NULL REFERENCES items(id) ON DELETE CASCADE,
  alt_item_id INTEGER NOT NULL REFERENCES items(id) ON DELETE CASCADE,
  kind        TEXT NOT NULL CHECK (kind IN ('include','exclude')),
  PRIMARY KEY (item_id, alt_item_id)
);

-- التشغيلات: كل إدخال شراء يصبح تشغيلة بتكلفتها وسعر بيعها وتاريخ انتهائها.
-- الكمية بأصغر وحدة (حبة) كعدد صحيح: علبة = strips_per_box × pills_per_strip.
CREATE TABLE lots (
  id          INTEGER PRIMARY KEY,
  item_id     INTEGER NOT NULL REFERENCES items(id),
  expiry      TEXT,
  cost_fils   INTEGER NOT NULL,
  sale_fils   INTEGER NOT NULL,
  qty_base    INTEGER NOT NULL DEFAULT 0,
  source_type TEXT,
  source_id   INTEGER,
  created_at  TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX idx_lots_item ON lots(item_id);

-- سجل كل إضافة وتعديل وحذف.
CREATE TABLE audit_log (
  id         INTEGER PRIMARY KEY,
  at         TEXT NOT NULL DEFAULT (datetime('now')),
  user_name  TEXT,
  entity     TEXT NOT NULL,
  entity_id  INTEGER,
  action     TEXT NOT NULL,
  before_json TEXT,
  after_json  TEXT
);
CREATE INDEX idx_audit_entity ON audit_log(entity, entity_id);

INSERT INTO tax_rates (id, name, rate_pct, margin_pct, price_method) VALUES
  (1, 'معفاة 0%', 0, 0, 'none'),
  (2, 'أدوية 4%', 4, 26, 'multiply'),
  (3, 'عامة 16%', 16, 21, 'add');

INSERT INTO settings (key, value) VALUES
  ('pharmacy_name', 'صيدلية عين كارم'),
  ('next_item_code', '20000001'),
  ('price_round_fils', '10');
