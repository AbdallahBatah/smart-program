-- الذمم والشيكات: أرصدة افتتاحية للموردين والعملاء، وسجل الشيكات.
CREATE TABLE account_openings (
  id          INTEGER PRIMARY KEY,
  kind        TEXT NOT NULL,                 -- supplier، customer
  supplier_id INTEGER REFERENCES suppliers(id) ON DELETE CASCADE,
  party_name  TEXT COLLATE NOCASE,
  amount_fils INTEGER NOT NULL,              -- المورد: ما علينا له. العميل: ما لنا عليه
  as_of       TEXT NOT NULL
);
CREATE UNIQUE INDEX idx_openings_supplier ON account_openings(supplier_id) WHERE kind = 'supplier';
CREATE UNIQUE INDEX idx_openings_customer ON account_openings(party_name) WHERE kind = 'customer';

CREATE TABLE cheques (
  id          INTEGER PRIMARY KEY,
  direction   TEXT NOT NULL,                 -- in = شيك مستلم من عميل، out = شيك صادر لمورد
  number      TEXT NOT NULL,
  bank        TEXT,
  amount_fils INTEGER NOT NULL,
  due_date    TEXT NOT NULL,
  party_name  TEXT,
  supplier_id INTEGER REFERENCES suppliers(id),
  status      TEXT NOT NULL DEFAULT 'pending', -- pending، deposited، collected، returned، endorsed، paid
  endorsed_to TEXT,
  notes       TEXT,
  history_json TEXT NOT NULL DEFAULT '[]',
  user_name   TEXT,
  created_at  TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX idx_cheques_due ON cheques(status, due_date);
