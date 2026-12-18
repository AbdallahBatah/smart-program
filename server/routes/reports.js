// محرك التقارير: كل تقرير تعريف واحد (عنوان، فلاتر، أعمدة، استعلام)، والواجهة تعرضه وتطبعه وتصدّره.
// أنواع الأعمدة: text، ltr، num (كمية)، money (فلس)، date، pct.
import { notFound } from '../http.js';
import { PAYABLES_SQL, RECEIVABLES_SQL } from './accounts.js';
import { LINE_NET, LINE_GROSS } from './insights.js';

const iso = (d) => d.toISOString().slice(0, 10);
const PER_BOX = '(MAX(1, i.strips_per_box) * MAX(1, i.pills_per_strip))';
const STOCK = '(SELECT COALESCE(SUM(qty_base), 0) FROM lots WHERE item_id = i.id)';
const SALES = "d.type = 'sale' AND d.status = 'posted'";
// مبيعات الأرشيف المنقولة من Smart Pharmacy بلا ضريبة مسجلة: تُحسب تقديرياً من نسبة ضريبة المادة (السعر شامل الضريبة).
export const LINE_TAX = `(CASE WHEN d.legacy = 1 AND l.tax_fils = 0 AND d.type IN ('sale','sale_return')
  THEN CAST(ROUND(l.total_fils * COALESCE((SELECT rate_pct FROM tax_rates WHERE id = i.tax_id), 0) / (100.0 + COALESCE((SELECT rate_pct FROM tax_rates WHERE id = i.tax_id), 0))) AS INTEGER) ELSE l.tax_fils END)`;
export const DOC_TAX = `(CASE WHEN d.legacy = 1 AND d.tax_fils = 0 AND d.type IN ('sale','sale_return')
  THEN COALESCE((SELECT SUM(CAST(ROUND(l.total_fils * tr.rate_pct / (100.0 + tr.rate_pct)) AS INTEGER)) FROM document_lines l JOIN items i ON i.id = l.item_id JOIN tax_rates tr ON tr.id = i.tax_id WHERE l.document_id = d.id), 0)
  ELSE d.tax_fils END)`;
const col = (key, label, type = 'text', total = false) => ({ key, label, type, total });
const TYPE_AR = "CASE d.type WHEN 'sale' THEN 'مبيعات' WHEN 'purchase' THEN 'مشتريات' WHEN 'stock_in' THEN 'سند إدخال' WHEN 'sale_return' THEN 'مرتجع بيع' WHEN 'purchase_return' THEN 'مرتجع شراء' WHEN 'stock_out' THEN 'سند إخراج' WHEN 'dispose' THEN 'إتلاف' ELSE d.type END";

export const REPORTS = {
  // ---------- المواد ----------
  shortages: {
    group: 'المواد', title: 'كشف النواقص', hint: 'مواد فعّالة بيعت خلال الفترة ورصيدها الآن عند حد الطلب أو أقل.', filters: ['from', 'to'],
    columns: [col('name', 'المادة', 'ltr'), col('supplier', 'المورد'), col('sold', 'المباع (علبة)', 'num'), col('stock', 'الرصيد', 'num'), col('reorder_level', 'حد الطلب', 'num')],
    sql: `SELECT * FROM (SELECT i.name, s.name AS supplier, SUM(l.qty_base) * 1.0 / ${PER_BOX} AS sold, ${STOCK} * 1.0 / ${PER_BOX} AS stock, i.reorder_level
          FROM document_lines l JOIN documents d ON d.id = l.document_id JOIN items i ON i.id = l.item_id LEFT JOIN suppliers s ON s.id = i.supplier_id
          WHERE ${SALES} AND d.doc_date BETWEEN :from AND :to AND i.is_active = 1 AND (:supplier = 0 OR i.supplier_id = :supplier)
          GROUP BY i.id, s.id) shortage_rows WHERE stock <= MAX(reorder_level, 0) ORDER BY sold DESC LIMIT 2000`,
    filtersExtra: ['supplier'],
  },
  order_by_sales: {
    group: 'المواد', title: 'طلبية حسب البيع', hint: 'الكمية المقترحة = مبيعات الفترة ناقص الرصيد الحالي.', filters: ['from', 'to', 'supplier'],
    columns: [col('name', 'المادة', 'ltr'), col('supplier', 'المورد'), col('sold', 'المباع', 'num'), col('stock', 'الرصيد', 'num'), col('suggest', 'المقترح طلبه', 'num', true), col('cost_fils', 'آخر كلفة', 'money')],
    sql: `SELECT * FROM (SELECT i.name, s.name AS supplier, SUM(l.qty_base) * 1.0 / ${PER_BOX} AS sold, ${STOCK} * 1.0 / ${PER_BOX} AS stock,
                 CAST(ROUND(SUM(l.qty_base) * 1.0 / ${PER_BOX} - ${STOCK} * 1.0 / ${PER_BOX} + 0.49) AS INTEGER) AS suggest, i.cost_fils
          FROM document_lines l JOIN documents d ON d.id = l.document_id JOIN items i ON i.id = l.item_id LEFT JOIN suppliers s ON s.id = i.supplier_id
          WHERE ${SALES} AND d.doc_date BETWEEN :from AND :to AND i.is_active = 1 AND (:supplier = 0 OR i.supplier_id = :supplier)
          GROUP BY i.id, s.id) order_rows WHERE suggest > 0 ORDER BY supplier, name LIMIT 3000`,
  },
  expired: {
    group: 'المواد', title: 'المواد المنتهية', hint: 'تشغيلات انتهت ولها رصيد.', filters: [],
    columns: [col('name', 'المادة', 'ltr'), col('supplier', 'المورد'), col('expiry', 'الانتهاء', 'date'), col('boxes', 'الكمية', 'num'), col('value_fils', 'القيمة بالكلفة', 'money', true)],
    sql: `SELECT i.name, s.name AS supplier, l.expiry, l.qty_base * 1.0 / ${PER_BOX} AS boxes, CAST(ROUND(l.qty_base * 1.0 / ${PER_BOX} * l.cost_fils) AS INTEGER) AS value_fils
          FROM lots l JOIN items i ON i.id = l.item_id LEFT JOIN suppliers s ON s.id = i.supplier_id
          WHERE l.qty_base > 0 AND l.expiry IS NOT NULL AND l.expiry < :today ORDER BY l.expiry LIMIT 5000`,
  },
  near_expiry: {
    group: 'المواد', title: 'قريبة الانتهاء', hint: 'تشغيلات تنتهي خلال عدد الأيام المحدد.', filters: ['days', 'supplier'],
    columns: [col('name', 'المادة', 'ltr'), col('supplier', 'المورد'), col('expiry', 'الانتهاء', 'date'), col('days_left', 'أيام', 'num'), col('boxes', 'الكمية', 'num'), col('value_fils', 'القيمة بالكلفة', 'money', true)],
    sql: `SELECT i.name, s.name AS supplier, l.expiry, CAST(julianday(l.expiry) - julianday(:today) AS INTEGER) AS days_left, l.qty_base * 1.0 / ${PER_BOX} AS boxes,
                 CAST(ROUND(l.qty_base * 1.0 / ${PER_BOX} * l.cost_fils) AS INTEGER) AS value_fils
          FROM lots l JOIN items i ON i.id = l.item_id LEFT JOIN suppliers s ON s.id = i.supplier_id
          WHERE l.qty_base > 0 AND l.expiry >= :today AND l.expiry <= date(:today, '+' || :days || ' days') AND (:supplier = 0 OR i.supplier_id = :supplier)
          ORDER BY l.expiry LIMIT 5000`,
  },
  no_movement: {
    group: 'المواد', title: 'مواد عديمة الحركة', hint: 'لها رصيد ولم تُبَع خلال الفترة.', filters: ['from', 'to'],
    columns: [col('name', 'المادة', 'ltr'), col('supplier', 'المورد'), col('stock', 'الرصيد', 'num'), col('value_fils', 'القيمة بالكلفة', 'money', true), col('last_sale', 'آخر بيع', 'date')],
    sql: `SELECT i.name, s.name AS supplier, st.q * 1.0 / ${PER_BOX} AS stock, st.v AS value_fils, ls.last_sale
          FROM items i JOIN (SELECT lo.item_id, SUM(lo.qty_base) AS q, CAST(SUM(ROUND(lo.qty_base * 1.0 / (MAX(1, it.strips_per_box) * MAX(1, it.pills_per_strip)) * lo.cost_fils)) AS INTEGER) AS v
                             FROM lots lo JOIN items it ON it.id = lo.item_id WHERE lo.qty_base > 0 GROUP BY lo.item_id) st ON st.item_id = i.id
          LEFT JOIN (SELECT l.item_id, MAX(d.doc_date) AS last_sale FROM document_lines l JOIN documents d ON d.id = l.document_id WHERE ${SALES} GROUP BY l.item_id) ls ON ls.item_id = i.id
          LEFT JOIN suppliers s ON s.id = i.supplier_id
          WHERE ls.last_sale IS NULL OR ls.last_sale < :from OR (ls.last_sale > :to AND i.id NOT IN
                (SELECT l.item_id FROM document_lines l JOIN documents d ON d.id = l.document_id WHERE ${SALES} AND d.doc_date BETWEEN :from AND :to))
          ORDER BY value_fils DESC LIMIT 5000`,
  },
  stock_list: {
    group: 'المواد', title: 'كشف المواد المتوفرة', hint: 'كل مادة لها رصيد مع قيمتها بالكلفة وبالبيع.', filters: ['supplier'],
    columns: [col('name', 'المادة', 'ltr'), col('supplier', 'المورد'), col('stock', 'الرصيد', 'num'), col('sale_fils', 'سعر البيع', 'money'), col('cost_value_fils', 'القيمة بالكلفة', 'money', true), col('sale_value_fils', 'القيمة بالبيع', 'money', true)],
    sql: `SELECT i.name, s.name AS supplier, SUM(l.qty_base) * 1.0 / ${PER_BOX} AS stock, i.sale_fils,
                 CAST(SUM(ROUND(l.qty_base * 1.0 / ${PER_BOX} * l.cost_fils)) AS INTEGER) AS cost_value_fils, CAST(SUM(ROUND(l.qty_base * 1.0 / ${PER_BOX} * l.sale_fils)) AS INTEGER) AS sale_value_fils
          FROM lots l JOIN items i ON i.id = l.item_id LEFT JOIN suppliers s ON s.id = i.supplier_id
          WHERE l.qty_base > 0 AND (:supplier = 0 OR i.supplier_id = :supplier) GROUP BY i.id, s.id ORDER BY i.name LIMIT 10000`,
  },
  stock_detail: {
    group: 'المواد', title: 'كشف مواد تفصيلي (بالتشغيلات)', hint: 'كل تشغيلة بتاريخ انتهائها وكلفتها وسعرها.', filters: ['supplier'],
    columns: [col('name', 'المادة', 'ltr'), col('expiry', 'الانتهاء', 'date'), col('boxes', 'الكمية', 'num'), col('cost_fils', 'الكلفة', 'money'), col('sale_fils', 'سعر البيع', 'money'), col('value_fils', 'القيمة بالكلفة', 'money', true)],
    sql: `SELECT i.name, l.expiry, l.qty_base * 1.0 / ${PER_BOX} AS boxes, l.cost_fils, l.sale_fils, CAST(ROUND(l.qty_base * 1.0 / ${PER_BOX} * l.cost_fils) AS INTEGER) AS value_fils
          FROM lots l JOIN items i ON i.id = l.item_id WHERE l.qty_base > 0 AND (:supplier = 0 OR i.supplier_id = :supplier) ORDER BY i.name, l.expiry LIMIT 10000`,
  },
  by_supplier: {
    group: 'المواد', title: 'المخزون حسب المورد', hint: 'عدد المواد وقيمة المخزون لكل مورد.', filters: [],
    columns: [col('supplier', 'المورد'), col('items', 'عدد المواد', 'num', true), col('cost_value_fils', 'القيمة بالكلفة', 'money', true), col('sale_value_fils', 'القيمة بالبيع', 'money', true)],
    sql: `SELECT COALESCE(s.name, 'بلا مورد') AS supplier, COUNT(DISTINCT i.id) AS items,
                 CAST(SUM(ROUND(l.qty_base * 1.0 / ${PER_BOX} * l.cost_fils)) AS INTEGER) AS cost_value_fils, CAST(SUM(ROUND(l.qty_base * 1.0 / ${PER_BOX} * l.sale_fils)) AS INTEGER) AS sale_value_fils
          FROM lots l JOIN items i ON i.id = l.item_id LEFT JOIN suppliers s ON s.id = i.supplier_id WHERE l.qty_base > 0 GROUP BY s.id ORDER BY cost_value_fils DESC`,
  },
  price_list: {
    group: 'المواد', title: 'عرض الأسعار', hint: 'قائمة أسعار البيع للمواد المتوفرة، مع سعر وحدة التجزئة إن وُجد.', filters: ['supplier'],
    columns: [col('name', 'المادة', 'ltr'), col('barcode', 'الباركود', 'ltr'), col('sale_fils', 'سعر العلبة', 'money'), col('strip_fils', 'سعر الشريط', 'money'), col('pill_fils', 'سعر الحبة', 'money'), col('stock', 'الرصيد', 'num')],
    sql: `SELECT i.name, (SELECT barcode FROM item_barcodes WHERE item_id = i.id ORDER BY id LIMIT 1) AS barcode, i.sale_fils, i.strip_fils, i.pill_fils, ${STOCK} * 1.0 / ${PER_BOX} AS stock
          FROM items i WHERE i.is_active = 1 AND ${STOCK} > 0 AND (:supplier = 0 OR i.supplier_id = :supplier) ORDER BY i.name LIMIT 10000`,
  },
  alternatives: {
    group: 'المواد', title: 'كشف البدائل', hint: 'المواد المتوفرة مجمّعة حسب الاسم العلمي.', filters: [],
    columns: [col('scientific', 'الاسم العلمي', 'ltr'), col('name', 'المادة', 'ltr'), col('stock', 'الرصيد', 'num'), col('sale_fils', 'سعر البيع', 'money')],
    sql: `SELECT sc.name AS scientific, i.name, ${STOCK} * 1.0 / ${PER_BOX} AS stock, i.sale_fils
          FROM items i JOIN scientific_names sc ON sc.id = i.scientific_id WHERE i.is_active = 1 AND ${STOCK} > 0 ORDER BY sc.name, i.name LIMIT 10000`,
  },
  // ---------- الفواتير والحركات ----------
  invoice_items: {
    group: 'الفواتير والحركات', title: 'كشف فواتير مواد', hint: 'سطور المستندات خلال الفترة.', filters: ['from', 'to', 'doctype'],
    columns: [col('doc_date', 'التاريخ', 'date'), col('number', 'المستند', 'ltr'), col('type_label', 'النوع'), col('name', 'المادة', 'ltr'), col('qty_text', 'الكمية', 'ltr'), col('price_fils', 'السعر', 'money'), col('discount_pct', 'خصم %', 'num'), col('total_fils', 'المجموع', 'money', true)],
    sql: `SELECT d.doc_date, d.number, ${TYPE_AR} AS type_label, i.name, l.qty_text, l.price_fils, l.discount_pct, l.total_fils
          FROM document_lines l JOIN documents d ON d.id = l.document_id JOIN items i ON i.id = l.item_id
          WHERE d.status = 'posted' AND d.doc_date BETWEEN :from AND :to AND (:doctype = '' OR d.type = :doctype) ORDER BY d.doc_date, d.id, l.line_no LIMIT 20000`,
  },
  item_sales: {
    group: 'الفواتير والحركات', title: 'مبيعات المواد تجميعي', hint: 'كل مادة: الكمية المباعة والقيمة والربح.', filters: ['from', 'to'],
    columns: [col('name', 'المادة', 'ltr'), col('boxes', 'الكمية', 'num'), col('total_fils', 'المبيعات', 'money', true), col('cost_fils', 'الكلفة', 'money', true), col('profit_fils', 'الربح بدون ضريبة', 'money', true), col('profit_with_tax_fils', 'الربح مع الضريبة', 'money', true)],
    sql: `SELECT i.name, SUM(l.qty_base) * 1.0 / ${PER_BOX} AS boxes, SUM(l.total_fils) AS total_fils, SUM(l.cost_fils) AS cost_fils, SUM(l.total_fils - ${LINE_TAX} - l.cost_fils) AS profit_fils, SUM(l.total_fils - l.cost_fils) AS profit_with_tax_fils
          FROM document_lines l JOIN documents d ON d.id = l.document_id JOIN items i ON i.id = l.item_id
          WHERE ${SALES} AND d.doc_date BETWEEN :from AND :to GROUP BY i.id ORDER BY total_fils DESC LIMIT 10000`,
  },
  movements_summary: {
    group: 'الفواتير والحركات', title: 'ملخص الحركات', hint: 'عدد وقيمة كل نوع مستند خلال الفترة.', filters: ['from', 'to'],
    columns: [col('type_label', 'النوع'), col('count', 'العدد', 'num', true), col('net_fils', 'قبل الضريبة', 'money', true), col('tax_fils', 'الضريبة', 'money', true), col('total_fils', 'الإجمالي', 'money', true)],
    sql: `SELECT ${TYPE_AR} AS type_label, COUNT(*) AS count, SUM(d.total_fils - d.tax_fils) AS net_fils, SUM(d.tax_fils) AS tax_fils, SUM(d.total_fils) AS total_fils
          FROM documents d WHERE d.status = 'posted' AND d.doc_date BETWEEN :from AND :to GROUP BY d.type ORDER BY total_fils DESC`,
  },
  daily_sales: {
    group: 'الفواتير والحركات', title: 'المبيعات اليومية', hint: 'عدد الفواتير والمبيعات والربح لكل يوم.', filters: ['from', 'to'],
    columns: [col('doc_date', 'التاريخ', 'date'), col('count', 'الفواتير', 'num', true), col('total_fils', 'المبيعات', 'money', true), col('tax_fils', 'الضريبة', 'money', true), col('cost_fils', 'الكلفة', 'money', true), col('profit_fils', 'الربح بدون ضريبة', 'money', true), col('profit_with_tax_fils', 'الربح مع الضريبة', 'money', true)],
    sql: `SELECT d.doc_date, COUNT(*) AS count, SUM(d.total_fils) AS total_fils, SUM(${DOC_TAX}) AS tax_fils, SUM(d.cost_fils) AS cost_fils, SUM(d.total_fils - ${DOC_TAX} - d.cost_fils) AS profit_fils, SUM(d.total_fils - d.cost_fils) AS profit_with_tax_fils
          FROM documents d WHERE ${SALES} AND d.doc_date BETWEEN :from AND :to GROUP BY d.doc_date ORDER BY d.doc_date`,
  },
  customers: {
    group: 'الفواتير والحركات', title: 'فواتير العملاء', hint: 'المبيعات المسجلة على اسم حساب أو عميل.', filters: ['from', 'to'],
    columns: [col('party_name', 'العميل'), col('count', 'الفواتير', 'num', true), col('total_fils', 'الإجمالي', 'money', true), col('credit_fils', 'منها ذمم', 'money', true)],
    sql: `SELECT d.party_name, COUNT(*) AS count, SUM(d.total_fils) AS total_fils, SUM(CASE WHEN d.pay_mode = 'credit' THEN d.total_fils ELSE 0 END) AS credit_fils
          FROM documents d WHERE ${SALES} AND d.party_name IS NOT NULL AND d.party_name <> '' AND d.doc_date BETWEEN :from AND :to GROUP BY d.party_name ORDER BY total_fils DESC LIMIT 5000`,
  },
  purchases_by_supplier: {
    group: 'الفواتير والحركات', title: 'المشتريات حسب المورد', hint: 'فواتير المشتريات وسندات الإدخال لكل مورد.', filters: ['from', 'to'],
    columns: [col('supplier', 'المورد'), col('count', 'الفواتير', 'num', true), col('tax_fils', 'الضريبة', 'money', true), col('total_fils', 'الإجمالي', 'money', true), col('credit_fils', 'منها آجل', 'money', true)],
    sql: `SELECT COALESCE(s.name, 'بلا مورد') AS supplier, COUNT(*) AS count, SUM(d.tax_fils) AS tax_fils, SUM(d.total_fils) AS total_fils, SUM(CASE WHEN d.pay_mode = 'credit' THEN d.total_fils ELSE 0 END) AS credit_fils
          FROM documents d LEFT JOIN suppliers s ON s.id = d.supplier_id WHERE d.type IN ('purchase','stock_in') AND d.status = 'posted' AND d.doc_date BETWEEN :from AND :to GROUP BY s.id ORDER BY total_fils DESC`,
  },
  // ---------- الصندوق ----------
  cash_vouchers: {
    group: 'الصندوق', title: 'كشف المقبوضات والمدفوعات', hint: 'سندات القبض والصرف خلال الفترة. الصرف بالسالب.', filters: ['from', 'to'],
    columns: [col('doc_date', 'التاريخ', 'date'), col('number', 'السند', 'ltr'), col('type_label', 'النوع'), col('detail', 'البيان'), col('method', 'الطريقة'), col('amount_fils', 'المبلغ', 'money', true)],
    sql: `SELECT v.doc_date, v.number, CASE v.type WHEN 'receipt' THEN 'قبض' ELSE 'صرف' END AS type_label,
                 TRIM(COALESCE(c.name, s.name, v.party_name, '') || ' ' || COALESCE(v.notes, '')) AS detail,
                 CASE v.method WHEN 'cash' THEN 'نقدي' WHEN 'bank' THEN 'بنك' ELSE 'شيك' END AS method,
                 CASE v.type WHEN 'receipt' THEN v.amount_fils ELSE -v.amount_fils END AS amount_fils
          FROM cash_vouchers v LEFT JOIN expense_categories c ON c.id = v.category_id LEFT JOIN suppliers s ON s.id = v.supplier_id
          WHERE v.status = 'posted' AND v.doc_date BETWEEN :from AND :to ORDER BY v.doc_date, v.id LIMIT 10000`,
  },
  expenses: {
    group: 'الصندوق', title: 'المصاريف حسب التصنيف', hint: 'سندات الصرف من نوع مصروف.', filters: ['from', 'to'],
    columns: [col('category', 'التصنيف'), col('count', 'السندات', 'num', true), col('amount_fils', 'المبلغ', 'money', true)],
    sql: `SELECT c.name AS category, COUNT(*) AS count, SUM(v.amount_fils) AS amount_fils FROM cash_vouchers v JOIN expense_categories c ON c.id = v.category_id
          WHERE v.status = 'posted' AND v.type = 'payment' AND v.kind = 'expense' AND v.doc_date BETWEEN :from AND :to GROUP BY c.id ORDER BY amount_fils DESC`,
  },
  shift_closes: {
    group: 'الصندوق', title: 'كشف إغلاق الورديات', hint: 'المتوقع والمعدود والفرق لكل إغلاق.', filters: ['from', 'to'],
    columns: [col('closed', 'وقت الإغلاق', 'ltr'), col('user_name', 'المستخدم'), col('expected_fils', 'المتوقع', 'money'), col('counted_fils', 'المعدود', 'money'), col('diff_fils', 'الفرق', 'money', true), col('notes', 'ملاحظات')],
    sql: `SELECT datetime(closed_at, 'localtime') AS closed, user_name, expected_fils, counted_fils, diff_fils, notes FROM shift_closes
          WHERE date(closed_at, 'localtime') BETWEEN :from AND :to ORDER BY id DESC`,
  },
  payables: {
    group: 'الصندوق', title: 'ذمم الموردين (علينا)', hint: 'رصيد كل مورد: افتتاحي + مشتريات آجلة − مرتجعات − دفعات. لا يشمل أرشيف Smart.', filters: [],
    columns: [col('supplier', 'المورد'), col('opening_fils', 'افتتاحي', 'money', true), col('purchases_fils', 'مشتريات آجلة', 'money', true), col('returns_fils', 'مرتجعات', 'money', true), col('paid_fils', 'المدفوع', 'money', true), col('balance_fils', 'الرصيد', 'money', true)],
    sql: `SELECT *, opening_fils + purchases_fils - returns_fils - paid_fils AS balance_fils FROM (${PAYABLES_SQL}) WHERE opening_fils <> 0 OR purchases_fils <> 0 OR paid_fils <> 0 OR returns_fils <> 0 ORDER BY balance_fils DESC`,
  },
  receivables: {
    group: 'الصندوق', title: 'ذمم العملاء (لنا)', hint: 'رصيد كل عميل: افتتاحي + مبيعات ذمم − مرتجعات − تحصيلات. لا يشمل أرشيف Smart.', filters: [],
    columns: [col('party_name', 'العميل'), col('opening_fils', 'افتتاحي', 'money', true), col('sales_fils', 'مبيعات ذمم', 'money', true), col('returns_fils', 'مرتجعات', 'money', true), col('received_fils', 'المحصَّل', 'money', true), col('balance_fils', 'الرصيد', 'money', true)],
    sql: `SELECT *, opening_fils + sales_fils - returns_fils - received_fils AS balance_fils FROM (${RECEIVABLES_SQL}) ORDER BY balance_fils DESC`,
  },
  cheques: {
    group: 'الصندوق', title: 'كشف الشيكات', hint: 'الشيكات المستحقة خلال الفترة حسب تاريخ الاستحقاق.', filters: ['from', 'to'],
    columns: [col('due_date', 'الاستحقاق', 'date'), col('dir', 'النوع'), col('number', 'رقم الشيك', 'ltr'), col('bank', 'البنك'), col('party', 'الاسم'), col('status', 'الحالة'), col('amount_fils', 'المبلغ', 'money', true)],
    sql: `SELECT c.due_date, CASE c.direction WHEN 'in' THEN 'مستلم' ELSE 'صادر' END AS dir, c.number, c.bank, COALESCE(s.name, c.party_name) AS party,
                 CASE c.status WHEN 'pending' THEN 'في الصندوق' WHEN 'deposited' THEN 'مودَع' WHEN 'collected' THEN 'محصَّل' WHEN 'returned' THEN 'مرتجع' WHEN 'endorsed' THEN 'مجيَّر' ELSE 'مصروف' END AS status, c.amount_fils
          FROM cheques c LEFT JOIN suppliers s ON s.id = c.supplier_id WHERE c.due_date BETWEEN :from AND :to ORDER BY c.due_date, c.id`,
  },
  cheques_monthly: {
    group: 'الصندوق', title: 'ملخص الشيكات الشهري', hint: 'مجموع الشيكات المستلمة والصادرة لكل شهر استحقاق.', filters: [],
    columns: [col('month', 'الشهر', 'ltr'), col('in_count', 'مستلمة', 'num', true), col('in_fils', 'قيمة المستلمة', 'money', true), col('out_count', 'صادرة', 'num', true), col('out_fils', 'قيمة الصادرة', 'money', true)],
    sql: `SELECT substr(due_date, 1, 7) AS month, SUM(direction = 'in') AS in_count, SUM(CASE direction WHEN 'in' THEN amount_fils ELSE 0 END) AS in_fils,
                 SUM(direction = 'out') AS out_count, SUM(CASE direction WHEN 'out' THEN amount_fils ELSE 0 END) AS out_fils
          FROM cheques GROUP BY month ORDER BY month DESC`,
  },
  // ---------- التأمين ----------
  insurance_sales: {
    group: 'التأمين', title: 'مبيعات شركات التأمين', hint: 'فواتير التأمين لكل شركة: حصة المريض وحصة الشركة.', filters: ['from', 'to'],
    columns: [col('company', 'الشركة'), col('count', 'الفواتير', 'num', true), col('total_fils', 'إجمالي الفواتير', 'money', true), col('patient_fils', 'حصة المرضى', 'money', true), col('insurance_fils', 'حصة الشركة', 'money', true), col('unclaimed_fils', 'غير مطالَب به', 'money', true)],
    sql: `SELECT c.name AS company, COUNT(*) AS count, SUM(d.total_fils) AS total_fils, SUM(d.total_fils - d.insurance_fils) AS patient_fils, SUM(d.insurance_fils) AS insurance_fils,
                 SUM(CASE WHEN d.claim_id IS NULL THEN d.insurance_fils ELSE 0 END) AS unclaimed_fils
          FROM documents d JOIN insurance_companies c ON c.id = d.insurance_company_id
          WHERE d.type = 'sale' AND d.status = 'posted' AND d.insurance_fils > 0 AND d.doc_date BETWEEN :from AND :to GROUP BY c.id ORDER BY insurance_fils DESC`,
  },
  insurance_claims: {
    group: 'التأمين', title: 'كشف المطالبات', hint: 'كل مطالبة: المطلوب والمحصَّل والمرفوض والمتبقي.', filters: [],
    columns: [col('number', 'المطالبة', 'ltr'), col('company', 'الشركة'), col('to_date', 'حتى', 'date'), col('invoices', 'الفواتير', 'num', true), col('total_fils', 'المطلوب', 'money', true), col('collected_fils', 'المحصَّل', 'money', true), col('rejected_fils', 'المرفوض', 'money', true), col('due_fils', 'المتبقي', 'money', true)],
    sql: `SELECT c.number, i.name AS company, c.to_date, c.invoices, c.total_fils, c.collected_fils, c.rejected_fils, c.total_fils - c.collected_fils - c.rejected_fils AS due_fils
          FROM insurance_claims c JOIN insurance_companies i ON i.id = c.company_id ORDER BY c.id DESC`,
  },
  top_patients: {
    group: 'التأمين', title: 'الزبائن المميزون', hint: 'المرضى المعرَّفون مرتبون بقيمة مشترياتهم في الفترة.', filters: ['from', 'to'],
    columns: [col('name', 'المريض'), col('phone', 'الهاتف', 'ltr'), col('company', 'التأمين'), col('count', 'الفواتير', 'num', true), col('total_fils', 'المشتريات', 'money', true)],
    sql: `SELECT p.name, p.phone, c.name AS company, COUNT(*) AS count, SUM(d.total_fils) AS total_fils FROM documents d JOIN patients p ON p.id = d.patient_id LEFT JOIN insurance_companies c ON c.id = p.company_id
          WHERE d.type = 'sale' AND d.status = 'posted' AND d.doc_date BETWEEN :from AND :to GROUP BY p.id, c.id ORDER BY total_fils DESC LIMIT 500`,
  },
  // ---------- الأرباح والضريبة ----------
  profit: {
    group: 'الأرباح والضريبة', title: 'الأرباح والخسائر', hint: 'بترتيب كشف Smart: المبيعات قبل الضريبة وبعد خصم الفاتورة، ناقص كلفتها، ناقص صافي المردودات والإتلاف والمصاريف.', filters: ['from', 'to'],
    columns: [col('label', 'البند'), col('amount_fils', 'المبلغ', 'money')],
    sql: `WITH s AS (SELECT COALESCE(SUM(${LINE_NET}),0) AS t, COALESCE(SUM(l.cost_fils),0) AS c, COALESCE(SUM(${LINE_GROSS}),0) AS g FROM document_lines l JOIN documents d ON d.id = l.document_id WHERE ${SALES} AND d.doc_date BETWEEN :from AND :to),
               r AS (SELECT COALESCE(SUM(${LINE_NET}),0) AS t, COALESCE(SUM(l.cost_fils),0) AS c, COALESCE(SUM(${LINE_GROSS}),0) AS g FROM document_lines l JOIN documents d ON d.id = l.document_id WHERE d.type = 'sale_return' AND d.status = 'posted' AND d.doc_date BETWEEN :from AND :to),
               o AS (SELECT COALESCE(SUM(cost_fils),0) AS c FROM documents d WHERE d.type = 'dispose' AND d.status = 'posted' AND d.doc_date BETWEEN :from AND :to),
               e AS (SELECT COALESCE(SUM(amount_fils),0) AS a FROM cash_vouchers WHERE status = 'posted' AND type = 'payment' AND kind = 'expense' AND doc_date BETWEEN :from AND :to)
          SELECT 'مجموع المبيعات قبل الضريبة' AS label, s.t AS amount_fils FROM s
          UNION ALL SELECT 'تكلفة المبيعات', -s.c FROM s
          UNION ALL SELECT 'مجموع مردودات المبيعات', -r.t FROM r
          UNION ALL SELECT 'تكلفة مردودات المبيعات', r.c FROM r
          UNION ALL SELECT 'مجموع الإتلاف', -o.c FROM o
          UNION ALL SELECT 'مجموع المصاريف', -e.a FROM e
          UNION ALL SELECT 'الربح بدون ضريبة', s.t - s.c - (r.t - r.c) - o.c - e.a FROM s, r, o, e
          UNION ALL SELECT 'ضريبة المبيعات (بعد المردودات)', (s.g - s.t) - (r.g - r.t) FROM s, r
          UNION ALL SELECT 'الربح مع الضريبة', s.g - s.c - (r.g - r.c) - o.c - e.a FROM s, r, o, e`,
  },
  tax_summary: {
    group: 'الأرباح والضريبة', title: 'ملخص الضريبة', hint: 'ضريبة المبيعات والمشتريات حسب النسبة، والصافي المستحق. ضريبة مبيعات الأرشيف المنقول تقديرية من نسبة ضريبة المادة.', filters: ['from', 'to'],
    columns: [col('tax_pct', 'النسبة %', 'num'), col('sales_net_fils', 'مبيعات قبل الضريبة', 'money', true), col('sales_tax_fils', 'ضريبة المبيعات', 'money', true), col('purchase_net_fils', 'مشتريات قبل الضريبة', 'money', true), col('purchase_tax_fils', 'ضريبة المشتريات', 'money', true), col('due_fils', 'الصافي المستحق', 'money', true)],
    sql: `SELECT x.rate AS tax_pct,
                 SUM(CASE x.type WHEN 'sale' THEN x.total - x.tax WHEN 'sale_return' THEN -(x.total - x.tax) ELSE 0 END) AS sales_net_fils,
                 SUM(CASE x.type WHEN 'sale' THEN x.tax WHEN 'sale_return' THEN -x.tax ELSE 0 END) AS sales_tax_fils,
                 SUM(CASE x.type WHEN 'purchase' THEN x.net WHEN 'purchase_return' THEN -x.net ELSE 0 END) AS purchase_net_fils,
                 SUM(CASE x.type WHEN 'purchase' THEN x.tax WHEN 'purchase_return' THEN -x.tax ELSE 0 END) AS purchase_tax_fils,
                 SUM(CASE x.type WHEN 'sale' THEN x.tax WHEN 'sale_return' THEN -x.tax WHEN 'purchase' THEN -x.tax ELSE x.tax END) AS due_fils
          FROM (SELECT CASE d.type WHEN 'stock_in' THEN 'purchase' ELSE d.type END AS type, l.total_fils AS total, l.net_fils AS net, ${LINE_TAX} AS tax,
                       CASE WHEN d.legacy = 1 AND l.tax_fils = 0 AND d.type IN ('sale','sale_return') THEN COALESCE((SELECT rate_pct FROM tax_rates WHERE id = i.tax_id), 0) ELSE l.tax_pct END AS rate
                FROM document_lines l JOIN documents d ON d.id = l.document_id JOIN items i ON i.id = l.item_id
                WHERE d.status = 'posted' AND (d.type IN ('sale','sale_return','purchase','purchase_return') OR (d.type = 'stock_in' AND d.legacy = 0 AND d.tax_fils <> 0)) AND d.doc_date BETWEEN :from AND :to) x
          GROUP BY x.rate ORDER BY x.rate`,
  },
  tax_detail: {
    group: 'الأرباح والضريبة', title: 'تفصيلي ضريبة المبيعات', hint: 'كل فاتورة بيع ومرتجع مع ضريبتها.', filters: ['from', 'to'],
    columns: [col('doc_date', 'التاريخ', 'date'), col('number', 'المستند', 'ltr'), col('type_label', 'النوع'), col('net_fils', 'قبل الضريبة', 'money', true), col('tax_fils', 'الضريبة', 'money', true), col('total_fils', 'الإجمالي', 'money', true)],
    sql: `SELECT d.doc_date, d.number, ${TYPE_AR} AS type_label,
                 (d.total_fils - ${DOC_TAX}) * (CASE d.type WHEN 'sale' THEN 1 ELSE -1 END) AS net_fils, ${DOC_TAX} * (CASE d.type WHEN 'sale' THEN 1 ELSE -1 END) AS tax_fils, d.total_fils * (CASE d.type WHEN 'sale' THEN 1 ELSE -1 END) AS total_fils
          FROM documents d WHERE d.status = 'posted' AND d.type IN ('sale','sale_return') AND d.doc_date BETWEEN :from AND :to ORDER BY d.doc_date, d.id LIMIT 20000`,
  },
};

const DOC_TYPES = ['', 'sale', 'purchase', 'stock_in', 'sale_return', 'purchase_return', 'stock_out', 'dispose'];

export function registerReports(router, db) {
  router.get('/api/reports', () =>
    Object.entries(REPORTS).map(([key, r]) => ({ key, group: r.group, title: r.title, hint: r.hint, filters: [...r.filters, ...(r.filtersExtra || [])] })));

  router.get('/api/reports/:key', ({ params, query }) => {
    const r = REPORTS[params.key];
    if (!r) throw notFound('التقرير غير موجود');
    const date = (v, fallback) => (/^\d{4}-\d{2}-\d{2}$/.test(v || '') ? v : fallback);
    const today = iso(new Date());
    const all = {
      from: date(query.get('from'), `${today.slice(0, 7)}-01`), to: date(query.get('to'), today), today,
      days: Math.min(Math.max(Number(query.get('days')) || 90, 1), 3650), supplier: Number(query.get('supplier')) || 0,
      doctype: DOC_TYPES.includes(query.get('doctype') || '') ? query.get('doctype') || '' : '',
    };
    // يُمرَّر للاستعلام ما يستخدمه فقط.
    const bind = Object.fromEntries(Object.entries(all).filter(([k]) => new RegExp(`:${k}\\b`).test(r.sql)));
    const rows = db.prepare(r.sql).all(bind);
    const totals = {};
    for (const c of r.columns.filter((x) => x.total)) totals[c.key] = rows.reduce((s, row) => s + (Number(row[c.key]) || 0), 0);
    return { key: params.key, title: r.title, hint: r.hint, columns: r.columns, rows, totals, params: all };
  });
}
