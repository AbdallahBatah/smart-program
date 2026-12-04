-- الربط مع نظام الفوترة الوطني (JoFotara): حالة كل فاتورة ورمز QR المعتمد، وسجل لكل محاولة إرسال.
ALTER TABLE documents ADD COLUMN einv_uuid TEXT;
ALTER TABLE documents ADD COLUMN einv_icv INTEGER;
ALTER TABLE documents ADD COLUMN einv_status TEXT;      -- SUBMITTED، ALREADY_SUBMITTED، NOT_SUBMITTED، أو NULL لما لم يُرسل
ALTER TABLE documents ADD COLUMN einv_qr TEXT;
ALTER TABLE documents ADD COLUMN einv_error TEXT;
ALTER TABLE documents ADD COLUMN einv_sent_at TEXT;
CREATE INDEX idx_documents_einv ON documents(type, einv_status);

CREATE TABLE einv_log (
  id          INTEGER PRIMARY KEY,
  document_id INTEGER NOT NULL REFERENCES documents(id),
  at          TEXT NOT NULL DEFAULT (datetime('now')),
  http_status INTEGER,
  status      TEXT,
  message     TEXT,
  user_name   TEXT
);
CREATE INDEX idx_einv_log_doc ON einv_log(document_id);
