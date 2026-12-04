-- المحاسبة: شجرة الحسابات، القيود اليدوية، ودفتر الأستاذ العام.
-- القيود الآلية لا تُخزَّن: تُشتق مباشرة من المستندات والسندات (عرض gl)، فلا تختلف المحاسبة عن الحركة الفعلية أبداً.
CREATE TABLE accounts (
  code   TEXT PRIMARY KEY,
  name   TEXT NOT NULL,
  system INTEGER NOT NULL DEFAULT 0
);
INSERT INTO accounts (code, name, system) VALUES
  ('1101', 'الصندوق', 1), ('1102', 'البنك', 1), ('1104', 'بطاقات ومحافظ تحت التحصيل', 1), ('1105', 'شيكات برسم التحصيل', 1),
  ('1201', 'ذمم العملاء', 1), ('1202', 'ذمم شركات التأمين', 1), ('1301', 'المخزون', 1), ('1401', 'ضريبة المشتريات', 1),
  ('2101', 'ذمم الموردين', 1), ('2102', 'ضريبة المبيعات', 1), ('2103', 'إعارات الصيدليات', 1), ('2104', 'شيكات صادرة', 1),
  ('3101', 'رأس المال والأرصدة الافتتاحية', 1), ('3102', 'سحوبات المالك', 1),
  ('4101', 'المبيعات', 1), ('4102', 'مرتجعات المبيعات', 1), ('4201', 'إيرادات أخرى', 1),
  ('5101', 'كلفة البضاعة المباعة', 1), ('5102', 'إتلاف', 1), ('5103', 'فروقات الجرد', 1), ('5104', 'خصومات ومرفوضات التأمين', 1),
  ('5105', 'عينات وهدايا', 1), ('5299', 'مصاريف أخرى', 1);

CREATE TABLE journal_entries (
  id         INTEGER PRIMARY KEY,
  number     TEXT NOT NULL UNIQUE,
  doc_date   TEXT NOT NULL,
  memo       TEXT,
  user_name  TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE TABLE journal_lines (
  id          INTEGER PRIMARY KEY,
  entry_id    INTEGER NOT NULL REFERENCES journal_entries(id) ON DELETE CASCADE,
  account     TEXT NOT NULL,
  debit_fils  INTEGER NOT NULL DEFAULT 0,
  credit_fils INTEGER NOT NULL DEFAULT 0
);

CREATE VIEW gl AS
-- فاتورة المبيعات
SELECT d.doc_date AS date, d.number AS ref, 'فاتورة مبيعات' AS memo,
       CASE p.method WHEN 'cash' THEN '1101' WHEN 'credit' THEN '1201' WHEN 'insurance' THEN '1202' ELSE '1104' END AS account, p.amount_fils AS debit, 0 AS credit
  FROM document_payments p JOIN documents d ON d.id = p.document_id WHERE d.type = 'sale' AND d.status = 'posted' AND d.legacy = 0
UNION ALL SELECT doc_date, number, 'فاتورة مبيعات', '4101', 0, total_fils - tax_fils FROM documents WHERE type = 'sale' AND status = 'posted' AND legacy = 0
UNION ALL SELECT doc_date, number, 'ضريبة فاتورة مبيعات', '2102', 0, tax_fils FROM documents WHERE type = 'sale' AND status = 'posted' AND legacy = 0 AND tax_fils <> 0
UNION ALL SELECT doc_date, number, 'كلفة المبيعات', '5101', cost_fils, 0 FROM documents WHERE type = 'sale' AND status = 'posted' AND legacy = 0 AND cost_fils <> 0
UNION ALL SELECT doc_date, number, 'كلفة المبيعات', '1301', 0, cost_fils FROM documents WHERE type = 'sale' AND status = 'posted' AND legacy = 0 AND cost_fils <> 0
-- مرتجع البيع
UNION ALL SELECT doc_date, number, 'مرتجع بيع', '4102', total_fils - tax_fils, 0 FROM documents WHERE type = 'sale_return' AND status = 'posted' AND legacy = 0
UNION ALL SELECT doc_date, number, 'ضريبة مرتجع بيع', '2102', tax_fils, 0 FROM documents WHERE type = 'sale_return' AND status = 'posted' AND legacy = 0 AND tax_fils <> 0
UNION ALL SELECT doc_date, number, 'مرتجع بيع', CASE pay_mode WHEN 'credit' THEN '1201' WHEN 'cash' THEN '1101' ELSE '1104' END, 0, total_fils FROM documents WHERE type = 'sale_return' AND status = 'posted' AND legacy = 0
UNION ALL SELECT doc_date, number, 'كلفة مرتجع بيع', '1301', cost_fils, 0 FROM documents WHERE type = 'sale_return' AND status = 'posted' AND legacy = 0 AND cost_fils <> 0
UNION ALL SELECT doc_date, number, 'كلفة مرتجع بيع', '5101', 0, cost_fils FROM documents WHERE type = 'sale_return' AND status = 'posted' AND legacy = 0 AND cost_fils <> 0
-- المشتريات وسند الإدخال
UNION ALL SELECT doc_date, number, CASE type WHEN 'purchase' THEN 'فاتورة مشتريات' ELSE 'سند إدخال' END, '1301', total_fils - tax_fils, 0 FROM documents WHERE type IN ('purchase','stock_in') AND status = 'posted' AND legacy = 0
UNION ALL SELECT doc_date, number, 'ضريبة مشتريات', '1401', tax_fils, 0 FROM documents WHERE type IN ('purchase','stock_in') AND status = 'posted' AND legacy = 0 AND tax_fils <> 0
UNION ALL SELECT doc_date, number, CASE type WHEN 'purchase' THEN 'فاتورة مشتريات' ELSE 'سند إدخال' END, CASE pay_mode WHEN 'credit' THEN '2101' WHEN 'loan' THEN '2103' ELSE '1101' END, 0, total_fils
  FROM documents WHERE type IN ('purchase','stock_in') AND status = 'posted' AND legacy = 0
-- مرتجع الشراء
UNION ALL SELECT doc_date, number, 'مرتجع شراء', '1301', 0, total_fils - tax_fils FROM documents WHERE type = 'purchase_return' AND status = 'posted' AND legacy = 0
UNION ALL SELECT doc_date, number, 'ضريبة مرتجع شراء', '1401', 0, tax_fils FROM documents WHERE type = 'purchase_return' AND status = 'posted' AND legacy = 0 AND tax_fils <> 0
UNION ALL SELECT doc_date, number, 'مرتجع شراء', CASE pay_mode WHEN 'credit' THEN '2101' ELSE '1101' END, total_fils, 0 FROM documents WHERE type = 'purchase_return' AND status = 'posted' AND legacy = 0
-- سند الإخراج والإتلاف
UNION ALL SELECT doc_date, number, 'سند إخراج', CASE reason WHEN 'owner' THEN '3102' WHEN 'loan_out' THEN '2103' WHEN 'loan_return' THEN '2103' WHEN 'sample' THEN '5105' ELSE '5103' END, total_fils, 0
  FROM documents WHERE type = 'stock_out' AND status = 'posted' AND legacy = 0
UNION ALL SELECT doc_date, number, 'سند إخراج', '1301', 0, total_fils FROM documents WHERE type = 'stock_out' AND status = 'posted' AND legacy = 0
UNION ALL SELECT doc_date, number, 'سند إتلاف', '5102', total_fils, 0 FROM documents WHERE type = 'dispose' AND status = 'posted' AND legacy = 0
UNION ALL SELECT doc_date, number, 'سند إتلاف', '1301', 0, total_fils FROM documents WHERE type = 'dispose' AND status = 'posted' AND legacy = 0
-- سند الجرد: الفرق بإشارته
UNION ALL SELECT doc_date, number, 'فروقات جرد', '1301', MAX(total_fils, 0), MAX(-total_fils, 0) FROM documents WHERE type = 'stocktake' AND status = 'posted' AND total_fils <> 0
UNION ALL SELECT doc_date, number, 'فروقات جرد', '5103', MAX(-total_fils, 0), MAX(total_fils, 0) FROM documents WHERE type = 'stocktake' AND status = 'posted' AND total_fils <> 0
-- سندات القبض
UNION ALL SELECT doc_date, number, 'سند قبض' || COALESCE(' - ' || party_name, ''), CASE method WHEN 'cash' THEN '1101' WHEN 'bank' THEN '1102' ELSE '1105' END, amount_fils, 0 FROM cash_vouchers WHERE type = 'receipt' AND status = 'posted'
UNION ALL SELECT doc_date, number, 'سند قبض' || COALESCE(' - ' || party_name, ''), CASE kind WHEN 'customer' THEN '1201' ELSE '4201' END, 0, amount_fils FROM cash_vouchers WHERE type = 'receipt' AND status = 'posted'
-- سندات الصرف
UNION ALL SELECT doc_date, number, 'سند صرف' || COALESCE(' - ' || notes, ''), CASE method WHEN 'cash' THEN '1101' WHEN 'bank' THEN '1102' ELSE '2104' END, 0, amount_fils FROM cash_vouchers WHERE type = 'payment' AND status = 'posted'
UNION ALL SELECT doc_date, number, 'سند صرف' || COALESCE(' - ' || notes, ''),
       CASE kind WHEN 'supplier' THEN '2101' WHEN 'owner' THEN '3102' WHEN 'expense' THEN '52' || printf('%02d', category_id) ELSE '5299' END, amount_fils, 0 FROM cash_vouchers WHERE type = 'payment' AND status = 'posted'
-- مطالبات التأمين: خصم الشركة، التحصيل (إلى البنك)، والمرفوض
UNION ALL SELECT date(created_at), number, 'خصم شركة التأمين', '5104', discount_fils, 0 FROM insurance_claims WHERE discount_fils <> 0
UNION ALL SELECT date(created_at), number, 'خصم شركة التأمين', '1202', 0, discount_fils FROM insurance_claims WHERE discount_fils <> 0
UNION ALL SELECT to_date, number, 'تحصيل مطالبة تأمين', '1102', collected_fils, 0 FROM insurance_claims WHERE collected_fils <> 0
UNION ALL SELECT to_date, number, 'تحصيل مطالبة تأمين', '1202', 0, collected_fils FROM insurance_claims WHERE collected_fils <> 0
UNION ALL SELECT to_date, number, 'مرفوض مطالبة تأمين', '5104', rejected_fils, 0 FROM insurance_claims WHERE rejected_fils <> 0
UNION ALL SELECT to_date, number, 'مرفوض مطالبة تأمين', '1202', 0, rejected_fils FROM insurance_claims WHERE rejected_fils <> 0
-- الأرصدة الافتتاحية للموردين والعملاء
UNION ALL SELECT as_of, 'افتتاحي', 'رصيد افتتاحي مورد', '2101', MAX(-amount_fils, 0), MAX(amount_fils, 0) FROM account_openings WHERE kind = 'supplier'
UNION ALL SELECT as_of, 'افتتاحي', 'رصيد افتتاحي مورد', '3101', MAX(amount_fils, 0), MAX(-amount_fils, 0) FROM account_openings WHERE kind = 'supplier'
UNION ALL SELECT as_of, 'افتتاحي', 'رصيد افتتاحي عميل', '1201', MAX(amount_fils, 0), MAX(-amount_fils, 0) FROM account_openings WHERE kind = 'customer'
UNION ALL SELECT as_of, 'افتتاحي', 'رصيد افتتاحي عميل', '3101', MAX(-amount_fils, 0), MAX(amount_fils, 0) FROM account_openings WHERE kind = 'customer'
-- القيود اليدوية
UNION ALL SELECT e.doc_date, e.number, COALESCE(e.memo, 'قيد يدوي'), l.account, l.debit_fils, l.credit_fils FROM journal_lines l JOIN journal_entries e ON e.id = l.entry_id;
