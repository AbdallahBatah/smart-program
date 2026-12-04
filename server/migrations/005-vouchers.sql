-- المرتجعات وسند الإخراج والإتلاف: سبب السند، وربط المرتجع بالفاتورة الأصلية وسطورها.
ALTER TABLE documents ADD COLUMN reason TEXT;
ALTER TABLE documents ADD COLUMN source_document_id INTEGER REFERENCES documents(id);
ALTER TABLE document_lines ADD COLUMN source_line_id INTEGER REFERENCES document_lines(id);
CREATE INDEX idx_document_lines_source ON document_lines(source_line_id);
