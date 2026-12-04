-- نقاط الولاء للمرضى المعرَّفين: حركة لكل كسب أو استبدال، مرتبطة بفاتورتها.
CREATE TABLE loyalty_moves (
  id          INTEGER PRIMARY KEY,
  patient_id  INTEGER NOT NULL REFERENCES patients(id) ON DELETE CASCADE,
  document_id INTEGER REFERENCES documents(id),
  points      INTEGER NOT NULL,           -- موجب = كسب، سالب = استبدال
  note        TEXT,
  at          TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX idx_loyalty_patient ON loyalty_moves(patient_id);
CREATE INDEX idx_loyalty_doc ON loyalty_moves(document_id);
