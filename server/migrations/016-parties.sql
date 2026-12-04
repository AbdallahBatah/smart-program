-- تعريف الحسابات (العملاء وغيرهم) كما في شاشة «تعريف الحسابات» في Smart Pharmacy.
CREATE TABLE parties (
  id                  INTEGER PRIMARY KEY,
  name                TEXT NOT NULL,
  name_en             TEXT,
  kind                TEXT NOT NULL DEFAULT 'customer',
  parent_name         TEXT,
  code                TEXT,
  account_no          TEXT,
  card_no             TEXT,
  phone               TEXT,
  opening_debit_fils  INTEGER NOT NULL DEFAULT 0,
  opening_credit_fils INTEGER NOT NULL DEFAULT 0,
  is_main             INTEGER NOT NULL DEFAULT 0,
  is_vip              INTEGER NOT NULL DEFAULT 0,
  is_blacklisted      INTEGER NOT NULL DEFAULT 0,
  is_private          INTEGER NOT NULL DEFAULT 0,
  pass_hash           TEXT,
  salt                TEXT,
  hakeem_ref          TEXT,
  notes               TEXT,
  is_active           INTEGER NOT NULL DEFAULT 1,
  created_at          TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX idx_parties_name ON parties(name);
