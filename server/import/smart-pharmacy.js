// يحوّل «كشف المواد» المصدَّر من Smart Pharmacy إلى سجلات جاهزة للاستيراد.
// منطق خالص بلا قاعدة بيانات، ليُستخدم في الاستيراد وفي المعاينة قبل التنفيذ.

const COLUMNS = {
  code: 'الرمز', name: 'اسم المادة', reorder: 'الحد الادنى', purchase: 'سعر الشراء', cost: 'الكلفة', sale: 'سعر البيع',
  tax: 'الضريبة', qty: 'المتوفر', total: 'المجموع', supplier: 'المورد', group: 'المجموعة', location: 'الموقع', expiry: 'تاريخ الانتهاء',
};

const fils = (jod) => Math.round((Number(jod) || 0) * 1000);
const text = (v) => (v === null || v === undefined ? '' : String(v).trim());

// 30/02/2028 وأمثالها تُضبط على آخر يوم صحيح في الشهر.
export function parseExpiry(value) {
  const m = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(text(value));
  if (!m) return null;
  const [, d, mo, y] = m.map(Number);
  if (mo < 1 || mo > 12) return null;
  const last = new Date(Date.UTC(y, mo, 0)).getUTCDate();
  const day = Math.min(Math.max(d, 1), last);
  return `${y}-${String(mo).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
}

// الرصيد في البرنامج القديم: الجزء الصحيح علب، والكسر بالألف وحدات تجزئة (2.003 = علبتان و3 وحدات).
// عدد الوحدات في العلبة غير موجود في الكشف، فيُستخرج من المجموع: المجموع = الكلفة × (العلب + الوحدات ÷ العدد).
export function splitQuantity(qty, cost, total) {
  const whole = Math.floor(qty + 1e-9);
  const units = Math.round((qty - whole) * 1000);
  if (units === 0) return { whole, units: 0, perBox: 1, derived: true };
  const part = cost > 0 && total > 0 ? total / cost - whole : 0;
  const n = part > 0 ? units / part : 0;
  const rounded = Math.round(n);
  if (rounded >= units && rounded >= 2 && Math.abs(n - rounded) < 0.05) return { whole, units, perBox: rounded, derived: true };
  // تعذّر الاستخراج: نحفظ الكسر كما هو (وحدة = جزء من ألف من العلبة).
  return { whole, units, perBox: 1000, derived: false };
}

export function mapSmartPharmacyRows(rows) {
  const headerIndex = rows.findIndex((r) => r && r.includes(COLUMNS.code) && r.includes(COLUMNS.name));
  if (headerIndex < 0) throw new Error('لم أجد صف العناوين (الرمز، اسم المادة) في الملف');
  const header = rows[headerIndex].map(text);
  const col = {};
  for (const [key, label] of Object.entries(COLUMNS)) col[key] = header.indexOf(label);
  for (const key of ['code', 'name', 'sale', 'tax', 'qty']) {
    if (col[key] < 0) throw new Error(`العمود «${COLUMNS[key]}» غير موجود في الملف`);
  }
  const get = (row, key) => (col[key] >= 0 ? row[col[key]] : null);

  const items = [];
  const issues = [];
  const seen = new Set();
  rows.slice(headerIndex + 1).forEach((row, i) => {
    const line = headerIndex + 2 + i;
    const code = text(get(row, 'code'));
    const name = text(get(row, 'name'));
    if (!code && !name) return;
    if (!code || !name) return issues.push({ line, code, name, problem: 'رمز أو اسم ناقص' });
    if (seen.has(code)) return issues.push({ line, code, name, problem: 'رمز مكرر' });
    seen.add(code);
    const sale_fils = fils(get(row, 'sale'));
    if (sale_fils <= 0) return issues.push({ line, code, name, problem: 'بلا سعر بيع' });

    const cost = Number(get(row, 'cost')) || 0;
    const q = splitQuantity(Number(get(row, 'qty')) || 0, cost, Number(get(row, 'total')) || 0);
    const notes = [];
    if (!q.derived) notes.push('عدد وحدات العلبة غير معروف');
    if (cost <= 0) notes.push('بلا كلفة');
    else if (sale_fils < fils(cost)) notes.push('سعر البيع أقل من الكلفة');

    items.push({
      line, code, name,
      tax_pct: Number(get(row, 'tax')) || 0,
      cost_fils: fils(cost),
      sale_fils,
      reorder_level: Math.max(0, Number(get(row, 'reorder')) || 0),
      supplier: text(get(row, 'supplier')) || null,
      shelf: text(get(row, 'location')).replace(/\s*\/\s*/g, '/') || null,
      category: text(get(row, 'group')) || null,
      expiry: parseExpiry(get(row, 'expiry')),
      per_box: q.perBox,
      // سعر الوحدة غير موجود في الكشف: يُحسب من سعر العلبة ويُراجع لاحقاً.
      unit_fils: q.perBox > 1 ? Math.max(1, Math.round(sale_fils / q.perBox)) : null,
      qty_base: q.whole * q.perBox + q.units,
      notes,
    });
  });
  return { items, issues };
}

export function summarize({ items, issues }) {
  const count = (fn) => items.filter(fn).length;
  const taxes = {};
  for (const i of items) taxes[i.tax_pct] = (taxes[i.tax_pct] || 0) + 1;
  return {
    items: items.length,
    skipped: issues.length,
    taxes,
    suppliers: new Set(items.map((i) => i.supplier).filter(Boolean)).size,
    without_supplier: count((i) => !i.supplier),
    with_retail_units: count((i) => i.per_box > 1),
    retail_unknown: count((i) => i.notes.includes('عدد وحدات العلبة غير معروف')),
    without_expiry: count((i) => !i.expiry),
    without_cost: count((i) => i.notes.includes('بلا كلفة')),
    below_cost: count((i) => i.notes.includes('سعر البيع أقل من الكلفة')),
    stock_value_fils: Math.round(items.reduce((s, i) => s + (i.cost_fils * i.qty_base) / i.per_box, 0)),
  };
}

// يستخرج من «كشف فواتير مبيعات» التفصيلي ما لا يوجد في كشف المواد:
// الاسم العلمي لكل مادة، وآخر سعر بيعت به وحدة التجزئة فعلاً (للكميات الأقل من علبة).
export function mapSalesLines(rows) {
  const headerIndex = rows.findIndex((r) => r && r.includes('رمز المادة') && r.includes('رقم الفاتورة'));
  if (headerIndex < 0) throw new Error('لم أجد صف العناوين (رقم الفاتورة، رمز المادة) في كشف المبيعات');
  const header = rows[headerIndex].map(text);
  const at = (label) => header.indexOf(label);
  const col = { code: at('رمز المادة'), sci: at('الاسم العلمي'), qty: at('الكمية'), total: at('المجموع') };
  if (col.qty < 0 || col.total < 0) throw new Error('عمود الكمية أو المجموع غير موجود في كشف المبيعات');

  const scientific = new Map();
  const unitPrices = new Map();
  let lines = 0;
  for (const row of rows.slice(headerIndex + 1)) {
    const code = text(row[col.code]);
    if (!code) continue;
    lines++;
    const sci = col.sci >= 0 ? text(row[col.sci]) : '';
    if (sci) scientific.set(code, sci);
    const qty = Number(row[col.qty]) || 0;
    const units = Math.round(qty * 1000);
    const total = Number(row[col.total]) || 0;
    // السطور مرتبة برقم الفاتورة، فآخر سطر هو آخر سعر.
    if (qty > 0 && qty < 1 && units > 0 && total > 0) unitPrices.set(code, Math.round((total / units) * 1000));
  }
  return { lines, scientific, unitPrices };
}
