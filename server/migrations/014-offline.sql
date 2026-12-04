-- العمل بلا اتصال: كل فاتورة تُباع بلا اتصال تحمل معرّفاً فريداً حتى لا تُرحَّل مرتين.
ALTER TABLE documents ADD COLUMN offline_id TEXT;
CREATE UNIQUE INDEX idx_documents_offline ON documents(offline_id) WHERE offline_id IS NOT NULL;
