-- المستندات: فواتير المشتريات، سندات الإدخال، فواتير البيع.
-- كل مستند رأس وسطور، والأرقام تسلسل لكل نوع ببادئة (PUR-000001).

CREATE TABLE documents (
  id                    INTEGER PRIMARY KEY,
  type                  TEXT NOT NULL CHECK (type IN ('purchase','stock_in','sale')),
  number                TEXT NOT NULL UNIQUE,
  seq                   INTEGER NOT NULL,
  doc_date              TEXT NOT NULL,
  supplier_id           INTEGER REFERENCES suppliers(id),
  party_name            TEXT,                 -- اسم الزبون أو الحساب في البيع
  ref_no                TEXT,                 -- رقم فاتورة المورد
  pay_mode              TEXT NOT NULL,
  due_date              TEXT,
  stock_in_kind         TEXT,                 -- سند الإدخال: purchase = شراء غير ضريبي، loan = إعارة من صيدلية
  gross_fils            INTEGER NOT NULL DEFAULT 0,
  line_discount_fils    INTEGER NOT NULL DEFAULT 0,
  invoice_discount_fils INTEGER NOT NULL DEFAULT 0,
  net_fils              INTEGER NOT NULL DEFAULT 0,   -- قبل الضريبة
  tax_fils              INTEGER NOT NULL DEFAULT 0,
  total_fils            INTEGER NOT NULL DEFAULT 0,   -- النهائي
  cost_fils             INTEGER NOT NULL DEFAULT 0,   -- البيع: كلفة البضاعة المباعة
  discount_json         TEXT,
  notes                 TEXT,
  user_name             TEXT,
  status                TEXT NOT NULL DEFAULT 'posted',
  created_at            TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX idx_documents_type_date ON documents(type, doc_date);
-- رقم فاتورة المورد لا يتكرر لنفس المورد.
CREATE UNIQUE INDEX idx_documents_supplier_ref ON documents(supplier_id, ref_no)
  WHERE type = 'purchase' AND ref_no IS NOT NULL AND status = 'posted';

CREATE TABLE document_lines (
  id              INTEGER PRIMARY KEY,
  document_id     INTEGER NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
  line_no         INTEGER NOT NULL,
  item_id         INTEGER NOT NULL REFERENCES items(id),
  lot_id          INTEGER REFERENCES lots(id),
  expiry          TEXT,
  qty_base        INTEGER NOT NULL,           -- الكمية بأصغر وحدة
  bonus_base      INTEGER NOT NULL DEFAULT 0,
  qty_text        TEXT NOT NULL,              -- الكمية كما تُعرض (2.003)
  unit            TEXT,                       -- البيع بالتجزئة: strip أو pill
  price_fils      INTEGER NOT NULL,           -- الشراء: سعر شراء العلبة. البيع: سعر بيع العلبة
  unit_price_fils INTEGER,                    -- البيع: سعر وحدة التجزئة
  sale_fils       INTEGER,                    -- الشراء: سعر بيع العلبة
  discount_pct    REAL NOT NULL DEFAULT 0,
  discount_kind   TEXT,
  gross_fils      INTEGER NOT NULL,
  net_fils        INTEGER NOT NULL,
  tax_pct         REAL NOT NULL DEFAULT 0,
  tax_fils        INTEGER NOT NULL DEFAULT 0,
  total_fils      INTEGER NOT NULL,
  cost_fils       INTEGER NOT NULL DEFAULT 0  -- الشراء: كلفة العلبة الفعلية. البيع: كلفة الكمية المباعة
);
CREATE INDEX idx_document_lines_doc ON document_lines(document_id);
CREATE INDEX idx_document_lines_item ON document_lines(item_id);

CREATE TABLE document_payments (
  id          INTEGER PRIMARY KEY,
  document_id INTEGER NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
  method      TEXT NOT NULL,
  amount_fils INTEGER NOT NULL
);
CREATE INDEX idx_document_payments_doc ON document_payments(document_id);

CREATE INDEX idx_lots_item_expiry ON lots(item_id, expiry, sale_fils);
