-- التأمين والمرضى: الشركات وفئاتها، المرضى، ربط فاتورة البيع بالتأمين، والمطالبات.
CREATE TABLE insurance_companies (
  id        INTEGER PRIMARY KEY,
  name      TEXT NOT NULL UNIQUE COLLATE NOCASE,
  phone     TEXT,
  notes     TEXT,
  is_active INTEGER NOT NULL DEFAULT 1
);
CREATE TABLE insurance_classes (
  id           INTEGER PRIMARY KEY,
  company_id   INTEGER NOT NULL REFERENCES insurance_companies(id) ON DELETE CASCADE,
  name         TEXT NOT NULL,
  copay_pct    REAL NOT NULL DEFAULT 0,   -- نسبة تحمّل المريض من الفاتورة
  discount_pct REAL NOT NULL DEFAULT 0,   -- خصم الشركة على الصيدلية من حصتها عند المطالبة
  UNIQUE (company_id, name)
);
CREATE TABLE patients (
  id           INTEGER PRIMARY KEY,
  name         TEXT NOT NULL COLLATE NOCASE,
  phone        TEXT,
  company_id   INTEGER REFERENCES insurance_companies(id),
  class_id     INTEGER REFERENCES insurance_classes(id),
  card_no      TEXT,
  discount_pct REAL NOT NULL DEFAULT 0,   -- خصم ثابت للمريض (زبون مميز)
  notes        TEXT,
  is_active    INTEGER NOT NULL DEFAULT 1,
  created_at   TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX idx_patients_name ON patients(name);
CREATE TABLE insurance_claims (
  id             INTEGER PRIMARY KEY,
  company_id     INTEGER NOT NULL REFERENCES insurance_companies(id),
  number         TEXT NOT NULL UNIQUE,
  from_date      TEXT NOT NULL,
  to_date        TEXT NOT NULL,
  invoices       INTEGER NOT NULL,
  gross_fils     INTEGER NOT NULL,          -- حصة الشركة قبل خصمها
  discount_fils  INTEGER NOT NULL DEFAULT 0,
  total_fils     INTEGER NOT NULL,          -- المطلوب من الشركة
  collected_fils INTEGER NOT NULL DEFAULT 0,
  rejected_fils  INTEGER NOT NULL DEFAULT 0,
  status         TEXT NOT NULL DEFAULT 'sent', -- sent، partial، closed
  notes          TEXT,
  user_name      TEXT,
  created_at     TEXT NOT NULL DEFAULT (datetime('now'))
);
ALTER TABLE documents ADD COLUMN patient_id INTEGER REFERENCES patients(id);
ALTER TABLE documents ADD COLUMN insurance_company_id INTEGER REFERENCES insurance_companies(id);
ALTER TABLE documents ADD COLUMN insurance_class_id INTEGER REFERENCES insurance_classes(id);
ALTER TABLE documents ADD COLUMN approval_no TEXT;
ALTER TABLE documents ADD COLUMN insurance_fils INTEGER NOT NULL DEFAULT 0;
ALTER TABLE documents ADD COLUMN claim_id INTEGER REFERENCES insurance_claims(id);
CREATE INDEX idx_documents_insurance ON documents(insurance_company_id, claim_id);
