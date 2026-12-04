-- الصندوق: سندات القبض والصرف، تصنيفات المصاريف، وإغلاق الوردية.
CREATE TABLE expense_categories (
  id   INTEGER PRIMARY KEY,
  name TEXT NOT NULL UNIQUE COLLATE NOCASE
);
INSERT INTO expense_categories (name) VALUES ('رواتب'), ('إيجار'), ('كهرباء وماء'), ('هاتف وإنترنت'), ('صيانة'), ('مواصلات وتوصيل'), ('قرطاسية ومستلزمات'), ('رسوم وتراخيص'), ('مصاريف أخرى');

CREATE TABLE cash_vouchers (
  id          INTEGER PRIMARY KEY,
  type        TEXT NOT NULL,              -- receipt = سند قبض، payment = سند صرف
  number      TEXT NOT NULL UNIQUE,
  seq         INTEGER NOT NULL,
  doc_date    TEXT NOT NULL,
  doc_time    TEXT,
  amount_fils INTEGER NOT NULL,
  method      TEXT NOT NULL DEFAULT 'cash', -- cash، bank، cheque
  kind        TEXT NOT NULL,              -- القبض: customer (من ذمة عميل)، other. الصرف: supplier (دفعة لمورد)، expense (مصروف)، owner (سحوبات المالك)، other
  category_id INTEGER REFERENCES expense_categories(id),
  supplier_id INTEGER REFERENCES suppliers(id),
  party_name  TEXT,
  notes       TEXT,
  user_name   TEXT,
  status      TEXT NOT NULL DEFAULT 'posted',
  created_at  TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX idx_cash_vouchers_date ON cash_vouchers(doc_date, type);

CREATE TABLE shift_closes (
  id            INTEGER PRIMARY KEY,
  closed_at     TEXT NOT NULL DEFAULT (datetime('now', 'localtime')),
  from_at       TEXT,                      -- بداية الوردية = وقت الإغلاق السابق
  float_fils    INTEGER NOT NULL DEFAULT 0, -- الرصيد الافتتاحي في الدرج
  expected_fils INTEGER NOT NULL,
  counted_fils  INTEGER NOT NULL,
  diff_fils     INTEGER NOT NULL,
  kept_fils     INTEGER NOT NULL DEFAULT 0, -- ما يبقى في الدرج للوردية التالية
  details_json  TEXT,
  notes         TEXT,
  user_name     TEXT
);
