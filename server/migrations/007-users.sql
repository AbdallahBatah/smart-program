-- المستخدمون والصلاحيات وجلسات الدخول.
CREATE TABLE users (
  id               INTEGER PRIMARY KEY,
  username         TEXT NOT NULL UNIQUE COLLATE NOCASE,
  name             TEXT NOT NULL,
  pass_hash        TEXT NOT NULL,
  salt             TEXT NOT NULL,
  role             TEXT NOT NULL DEFAULT 'pharmacist',  -- admin، pharmacist، cashier
  permissions_json TEXT NOT NULL DEFAULT '[]',
  is_active        INTEGER NOT NULL DEFAULT 1,
  created_at       TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE TABLE sessions (
  token      TEXT PRIMARY KEY,
  user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  expires_at TEXT NOT NULL
);
