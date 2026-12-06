// بديل عن الخادم للنسخة التجريبية: نفس مسارات API لكن البيانات في المتصفح فقط.
// يُدمج في صفحة واحدة عبر scripts/build-demo.js ولا يُستخدم في البرنامج الفعلي.
import { calcPurchase, calcSale, parseSaleQty, formatSaleQty } from '../public/js/docs-calc.js';

export class ApiError extends Error {
  constructor(message, field = null, status = 400) {
    super(message);
    this.field = field;
    this.status = status;
  }
}

const STORE_KEY = 'pharmacy-demo-v4';
const fail = (message, field = null) => { throw new ApiError(message, field); };

function seed() {
  const db = {
    settings: { pharmacy_name: 'صيدلية عين كارم', price_round_fils: 10 },
    taxes: [
      { id: 1, name: 'معفاة 0%', rate_pct: 0, margin_pct: 0, price_method: 'none' },
      { id: 2, name: 'أدوية 4%', rate_pct: 4, margin_pct: 26, price_method: 'multiply' },
      { id: 3, name: 'عامة 16%', rate_pct: 16, margin_pct: 21, price_method: 'add' },
    ],
    categories: [], shelves: [], scientific_names: [], suppliers: [],
    items: [], lots: [], alternatives: [], nextId: 1, nextCode: 20000001,
  };
  const idOf = (table, name) => {
    let row = db[table].find((r) => r.name === name);
    if (!row) {
      row = { id: db.nextId++, name };
      if (table === 'suppliers') Object.assign(row, { phone: null, notes: null, is_active: 1 });
      db[table].push(row);
    }
    return row.id;
  };
  const rows = [
    ['VOLTFAST 50MG 30SACHETS', '6251617002435', 'Diclofenac Potassium', 'أدوية', 'A1', 'مستودع أدوية حسام النمر', 2, 3990, 5230, 1, 30, 3, 6, '2028-02-01'],
    ['PROSCAR (5MG) (28 TAB)', '6251623000340', 'Finasteride', 'أدوية', 'A2', 'شركة عمان للأدوية والتجارة', 2, 7270, 9530, 2, 14, 2, 1, '2026-11-11'],
    ['HI-DEE (50000 IU) (8 CAP)', '6251653220404', 'Cholecalciferol', 'مكملات', 'B1', 'مستودع درب العافية', 2, 4860, 6380, 1, 8, 4, 9.5, '2028-08-01'],
    ['IBUGESIC SUSP (100MG) (100 ML)', '6251107081018', 'Ibuprofen', 'أدوية', 'A3', 'مستودع أدوية حسام النمر', 2, 870, 1140, 1, 1, 5, 10, '2029-11-01'],
    ['AMOCLAN BID SUSP (600 MG) (75ML)', '6251065019412', 'Amoxicillin + Clavulanic Acid', 'أدوية', 'A3', 'شركة عمان للأدوية والتجارة', 2, 3730, 4890, 1, 1, 2, 0, null],
    ['VOTREX 75 MG/3 ML HOSPITAL BOX', '6251065002544', 'Diclofenac Sodium', 'أدوية', 'A1', 'شركة عمان للأدوية والتجارة', 2, 33050, 43320, 1, 100, 1, 1, '2029-05-01'],
    ['SIMILAC GOLD 3 800G', '5099864019032', null, 'أطفال', 'C1', 'مستودع أدوية حسام النمر', 1, 12730, 14000, 1, 1, 2, 5, '2028-02-28'],
    ['SAHHA RICE (250 MG)', '6253002801647', null, 'مكملات', 'B2', 'مستودع درب العافية', 1, 2250, 2500, 1, 1, 0, 2, '2027-07-01'],
    ['NIVEA CREAM (60ML)', '42164104', null, 'تجميل وعناية', 'D1', 'عصام درويش', 3, 900, 1500, 1, 1, 6, 5, '2028-08-30'],
    ['DETTOL SOAP ORIGINAL 125GM', '50158980', null, 'تجميل وعناية', 'D1', 'عصام درويش', 3, 500, 800, 1, 1, 6, 6, '2028-01-06'],
    ['VEET HAIR REMOVAL CREAM DRY SKIN', '5000309002755', null, 'تجميل وعناية', 'D2', 'عصام درويش', 3, 1750, 3000, 1, 1, 0, 2, '2028-07-30'],
    ['DIGITAL PERSONAL SCALE', '6908635496400', null, 'مستلزمات', 'E1', 'عصام درويش', 3, 3500, 6000, 1, 1, 1, 3, null],
  ];
  for (const [name, barcode, sci, cat, shelf, sup, tax, cost, sale, strips, pills, reorder, stock, expiry] of rows) {
    const id = db.nextId++;
    db.items.push({
      id, code: String(db.nextCode++), name, scientific_id: sci ? idOf('scientific_names', sci) : null,
      category_id: idOf('categories', cat), shelf_id: idOf('shelves', shelf), supplier_id: idOf('suppliers', sup), tax_id: tax,
      cost_fils: cost, sale_fils: sale, strips_per_box: strips, pills_per_strip: pills,
      strip_fils: strips > 1 ? Math.round(sale / strips / 10) * 10 : null,
      pill_fils: pills > 1 ? Math.round(sale / (strips * pills) / 10) * 10 : null,
      reorder_level: reorder, has_expiry: expiry ? 1 : 0, is_discountable: 1, is_controlled: 0, is_service: 0, is_active: 1,
      commission_pct: 0, points: 0, offer_fils: null, offer_from: null, offer_to: null, usage_notes: null, notes: null,
      barcodes: [barcode],
    });
    if (stock > 0) db.lots.push({ id: db.nextId++, item_id: id, expiry, cost_fils: cost, sale_fils: sale, qty_base: Math.round(stock * strips * pills) });
  }
  return db;
}

// إن وُجد ملف items.json بجانب الصفحة (كشف مواد محوَّل) تُبنى البيانات منه بدل العيّنة.
async function seedFromFile() {
  let rows;
  try {
    const res = await fetch('items.json');
    if (!res.ok) return null;
    rows = await res.json();
  } catch {
    return null;
  }
  const data = seed();
  Object.assign(data, { categories: [], shelves: [], scientific_names: [], suppliers: [], items: [], lots: [], alternatives: [] });
  const cache = new Map();
  const idOf = (table, name) => {
    if (!name) return null;
    const key = table + ':' + name;
    if (!cache.has(key)) {
      const row = { id: data.nextId++, name };
      if (table === 'suppliers') Object.assign(row, { phone: null, notes: null, is_active: 1 });
      data[table].push(row);
      cache.set(key, row.id);
    }
    return cache.get(key);
  };
  for (const r of rows) {
    let tax = data.taxes.find((t) => t.rate_pct === r.tax_pct);
    if (!tax) {
      tax = { id: data.nextId++, name: `ضريبة ${r.tax_pct}%`, rate_pct: r.tax_pct, margin_pct: 0, price_method: 'none' };
      data.taxes.push(tax);
    }
    const id = data.nextId++;
    data.items.push({
      id, code: r.code, name: r.name, scientific_id: null, category_id: idOf('categories', r.category), shelf_id: idOf('shelves', r.shelf),
      supplier_id: idOf('suppliers', r.supplier), tax_id: tax.id, cost_fils: r.cost_fils, sale_fils: r.sale_fils,
      strips_per_box: 1, pills_per_strip: r.per_box, strip_fils: null, pill_fils: r.unit_fils, reorder_level: r.reorder_level,
      has_expiry: r.expiry ? 1 : 0, is_discountable: 1, is_controlled: 0, is_service: 0, is_active: 1, commission_pct: 0, points: 0,
      offer_fils: null, offer_from: null, offer_to: null, usage_notes: null, notes: null, barcodes: [],
      retail_unit_unknown: r.per_box > 1 ? 1 : 0,
    });
    if (r.qty_base > 0) data.lots.push({ id: data.nextId++, item_id: id, expiry: r.expiry, cost_fils: r.cost_fils, sale_fils: r.sale_fils, qty_base: r.qty_base });
  }
  data.taxes.sort((a, b) => a.rate_pct - b.rate_pct);
  return data;
}

let db = null;
async function freshData() {
  return (await seedFromFile()) || seed();
}
const ready = (async () => {
  try {
    db = JSON.parse(localStorage.getItem(STORE_KEY));
  } catch {
    db = null;
  }
  if (!db) db = await freshData();
  db.docs ||= [];
  db.seq ||= {};
})();
function persist() {
  try {
    localStorage.setItem(STORE_KEY, JSON.stringify(db));
  } catch {
    /* التخزين غير متاح: تبقى البيانات حتى إغلاق الصفحة */
  }
}

const SIMPLE = {
  categories: ['categories', 'التصنيف', 'category_id'],
  shelves: ['shelves', 'موقع الرف', 'shelf_id'],
  'scientific-names': ['scientific_names', 'الاسم العلمي', 'scientific_id'],
  suppliers: ['suppliers', 'المورد', 'supplier_id'],
};
const byName = (a, b) => a.name.localeCompare(b.name, 'ar');
const nameOf = (table, id) => db[table].find((r) => r.id === id)?.name ?? null;
const perBox = (i) => Math.max(1, i.strips_per_box) * Math.max(1, i.pills_per_strip);
const stockText = (qtyBase, n) => {
  const whole = Math.floor(qtyBase / n);
  const units = qtyBase - whole * n;
  return units ? (whole + units / 1000).toFixed(3) : String(whole);
};
// فهارس للبحث السريع في آلاف المواد.
const indexOf = (rows) => new Map(rows.map((r) => [r.id, r]));

function context() {
  const lotsByItem = new Map();
  for (const l of db.lots) {
    if (l.qty_base <= 0) continue;
    if (!lotsByItem.has(l.item_id)) lotsByItem.set(l.item_id, []);
    lotsByItem.get(l.item_id).push(l);
  }
  return {
    lotsByItem, sci: indexOf(db.scientific_names), cat: indexOf(db.categories), shelf: indexOf(db.shelves),
    sup: indexOf(db.suppliers), tax: indexOf(db.taxes),
  };
}

function listRow(i, ctx = context()) {
  const lots = ctx.lotsByItem.get(i.id) || [];
  const qty_base = lots.reduce((s, l) => s + l.qty_base, 0);
  return {
    ...i, scientific_name: ctx.sci.get(i.scientific_id)?.name ?? null, category_name: ctx.cat.get(i.category_id)?.name ?? null,
    shelf_name: ctx.shelf.get(i.shelf_id)?.name ?? null, supplier_name: ctx.sup.get(i.supplier_id)?.name ?? null,
    tax_pct: ctx.tax.get(i.tax_id).rate_pct, qty_base, stock_boxes: qty_base / perBox(i), stock_text: stockText(qty_base, perBox(i)),
    nearest_expiry: lots.map((l) => l.expiry).filter(Boolean).sort()[0] ?? null, barcode: i.barcodes[0] ?? null,
  };
}

function alternativesOf(item) {
  const manual = db.alternatives.filter((a) => a.item_id === item.id || a.alt_item_id === item.id)
    .map((a) => ({ other: a.item_id === item.id ? a.alt_item_id : a.item_id, kind: a.kind }));
  const included = new Set(manual.filter((m) => m.kind === 'include').map((m) => m.other));
  const excluded = new Set(manual.filter((m) => m.kind === 'exclude').map((m) => m.other));
  const ctx = context();
  return db.items
    .filter((i) => i.id !== item.id && (included.has(i.id) || (item.scientific_id && i.scientific_id === item.scientific_id)))
    .sort(byName)
    .map((i) => ({ ...listRow(i, ctx), source: included.has(i.id) ? 'manual' : 'auto', excluded: excluded.has(i.id) && !included.has(i.id) }));
}

function fullItem(id) {
  const item = db.items.find((i) => i.id === id) || fail('المادة غير موجودة');
  const lots = db.lots.filter((l) => l.item_id === id && l.qty_base > 0).sort((a, b) => (a.expiry || '9').localeCompare(b.expiry || '9'));
  const row = listRow(item);
  return { ...row, lots: lots.map((l) => ({ ...l, qty_boxes: l.qty_base / perBox(item), qty_text: stockText(l.qty_base, perBox(item)) })), alternatives: alternativesOf(item) };
}

function parseItem(body, existingId = null) {
  const name = String(body.name ?? '').trim();
  if (!name) fail('اكتب اسم المادة', 'name');
  const supplier_id = Number(body.supplier_id) || null;
  const count = (v, label, field) => {
    const n = Number(v);
    if (v === '' || !Number.isInteger(n) || n < 1) fail(`اكتب ${label} (1 أو أكثر)`, field);
    return n;
  };
  const strips = count(body.strips_per_box, 'عدد الأشرطة في العلبة', 'strips_per_box');
  const pills = count(body.pills_per_strip, 'عدد الحبات في الشريط', 'pills_per_strip');
  if (!body.sale_fils || body.sale_fils <= 0) fail('اكتب سعر البيع', 'sale_fils');
  if (strips > 1 && !body.strip_fils) fail('اكتب سعر الشريط', 'strip_fils');
  if (pills > 1 && !body.pill_fils) fail('اكتب سعر الحبة', 'pill_fils');
  if (body.offer_fils && (!body.offer_from || !body.offer_to)) fail('حدد بداية العرض ونهايته', 'offer_from');
  if (body.offer_fils && body.offer_to < body.offer_from) fail('نهاية العرض قبل بدايته', 'offer_to');
  const barcodes = [...new Set((body.barcodes ?? []).map((b) => String(b).trim()).filter(Boolean))];
  for (const b of barcodes) {
    const clash = db.items.find((i) => i.id !== existingId && (i.barcodes.includes(b) || i.code === b));
    if (clash) fail(`الباركود «${b}» مستخدم للمادة «${clash.name}»`, 'barcodes');
  }
  const flag = (v) => (v ? 1 : 0);
  return {
    name, supplier_id, scientific_id: Number(body.scientific_id) || null, category_id: Number(body.category_id) || null,
    shelf_id: Number(body.shelf_id) || null, tax_id: Number(body.tax_id), cost_fils: body.cost_fils || 0, sale_fils: body.sale_fils,
    strips_per_box: strips, pills_per_strip: pills, strip_fils: strips > 1 ? body.strip_fils : null, pill_fils: pills > 1 ? body.pill_fils : null,
    reorder_level: Math.max(0, Number(body.reorder_level) || 0), has_expiry: flag(body.has_expiry), is_discountable: flag(body.is_discountable),
    is_controlled: flag(body.is_controlled), is_service: flag(body.is_service), is_active: flag(body.is_active),
    commission_pct: Math.max(0, Number(body.commission_pct) || 0), points: Math.max(0, Math.trunc(Number(body.points) || 0)),
    offer_fils: body.offer_fils || null, offer_from: body.offer_fils ? body.offer_from : null, offer_to: body.offer_fils ? body.offer_to : null,
    usage_notes: String(body.usage_notes ?? '').trim() || null, notes: String(body.notes ?? '').trim() || null, barcodes,
  };
}

function handle(method, path, body = {}) {
  const url = new URL(path, 'http://demo');
  const parts = url.pathname.replace(/^\/api\//, '').split('/');
  const [head, second, third, fourth] = parts;
  const id = Number(second);

  if (head === 'lookups') {
    return {
      taxes: db.taxes, categories: [...db.categories].sort(byName), shelves: [...db.shelves].sort(byName),
      scientific_names: [...db.scientific_names].sort(byName), suppliers: [...db.suppliers].sort(byName), settings: db.settings,
    };
  }
  if (head === 'settings') {
    if (!String(body.pharmacy_name ?? '').trim()) fail('اكتب اسم الصيدلية', 'name');
    db.settings = {
      ...db.settings, pharmacy_name: String(body.pharmacy_name).trim(), price_round_fils: Number(body.price_round_fils) || 10,
      ...Object.fromEntries(['pharmacy_logo', 'pharmacy_phone', 'pharmacy_address'].filter((k) => body[k] !== undefined).map((k) => [k, String(body[k] || '')])),
    };
    return { ok: true };
  }
  if (head === 'taxes') {
    const tax = db.taxes.find((t) => t.id === id) || fail('السجل غير موجود');
    const margin = Number(body.margin_pct);
    if (!Number.isFinite(margin) || margin < 0) fail('نسبة الربح غير صحيحة', 'margin_pct');
    Object.assign(tax, { margin_pct: margin, price_method: body.price_method });
    return tax;
  }
  if (SIMPLE[head]) {
    const [table, label, column] = SIMPLE[head];
    if (method === 'DELETE') {
      const used = db.items.filter((i) => i[column] === id).length;
      if (used) fail(`لا يمكن الحذف: ${label} مستخدم في ${used} مادة`);
      db[table] = db[table].filter((r) => r.id !== id);
      return { ok: true };
    }
    const name = String(body.name ?? '').trim();
    if (!name) fail(`اكتب ${label}`, 'name');
    if (db[table].some((r) => r.id !== id && r.name.toLowerCase() === name.toLowerCase())) fail(`${label} «${name}» موجود مسبقاً`, 'name');
    if (method === 'POST') {
      const row = { id: db.nextId++, name };
      if (table === 'suppliers') Object.assign(row, { phone: null, notes: null, is_active: 1 });
      db[table].push(row);
      return row;
    }
    const row = db[table].find((r) => r.id === id) || fail('السجل غير موجود');
    row.name = name;
    return row;
  }

  if (head === 'alerts') return systemAlerts();
  if (head === 'me') return { has_users: false, user: null, permissions: {}, roles: {} };
  if (head === 'dashboard') return dashboard();
  if (head === 'reports-x' && second === 'series') {
    const byDay = new Map();
    for (const d of db.docs.filter((x) => x.type === 'sale' || x.type === 'purchase')) {
      const p = byDay.get(d.doc_date) || { k: d.doc_date, invoices: 0, sales_fils: 0, net_fils: 0, gain_fils: 0, purchases_fils: 0 };
      if (d.type === 'sale') { p.invoices++; p.sales_fils += d.total_fils; p.net_fils += d.total_fils - (d.tax_fils || 0); p.gain_fils += d.total_fils - (d.tax_fils || 0) - (d.cost_fils || 0); } else p.purchases_fils += d.total_fils;
      byDay.set(d.doc_date, p);
    }
    return { group: 'day', points: [...byDay.values()].sort((a, b) => a.k.localeCompare(b.k)), methods: [{ method: 'cash', label: 'نقدي', amount_fils: db.docs.filter((x) => x.type === 'sale').reduce((n, x) => n + x.total_fils, 0) }] };
  }
  if (head === 'quick-search') {
    const q = (url.searchParams.get('q') || '').toLowerCase();
    if (url.searchParams.get('kind') === 'invoice') return { kind: 'invoice', rows: db.docs.filter((d) => d.type === 'sale' && `${d.number} ${d.party_name || ''}`.toLowerCase().includes(q)).slice(0, 50) };
    return { kind: 'item', rows: db.items.filter((i) => `${i.name} ${i.code || ''}`.toLowerCase().includes(q)).slice(0, 50).map((i) => ({ id: i.id, code: i.code, name: i.name, sale_fils: i.sale_fils, boxes: 0 })) };
  }
  if (head === 'reports-x' || head === 'cash-summary' || head === 'parties') fail('هذه الشاشة (الأرباح والخسائر، ملخص الصندوق، تعريف الحسابات) تعمل في البرنامج الفعلي على Replit، وليست في النسخة التجريبية.');
  if (head === 'insurance' || head === 'patients') fail('التأمين والمرضى يعملان في البرنامج الفعلي على Replit، وليسا في النسخة التجريبية.');
  if (head === 'cash') fail('الصندوق وسندات القبض والصرف وإغلاق الوردية تعمل في البرنامج الفعلي على Replit، وليست في النسخة التجريبية.');
  if (head === 'stocktake' || (head === 'items' && (second === 'bulk-price' || third === 'merge'))) fail('الجرد والدمج وتعديل الأسعار بالجملة تعمل في البرنامج الفعلي على Replit، وليست في النسخة التجريبية.');
  if (head === 'reports' && !second) return [{ key: 'demo', group: 'التقارير', title: 'التقارير في البرنامج الفعلي', hint: '', filters: [] }];
  if (head === 'reports') return { key: 'demo', title: 'التقارير', hint: 'التقارير (النواقص، المنتهية، عديمة الحركة، المبيعات، الأرباح، الضريبة وغيرها) تعمل في البرنامج الفعلي على Replit.', columns: [], rows: [], totals: {}, params: {} };
  if (head === 'ai' && second === 'status') return { enabled: false };
  if (head === 'ai') fail('خصائص الذكاء الاصطناعي تعمل في البرنامج الفعلي بعد إضافة مفتاح GEMINI_API_KEY، وليست في النسخة التجريبية.');
  if (head === 'purchases' && method === 'POST') return savePurchase(body);
  if (head === 'sales' && second === 'today') return salesToday();
  if (head === 'sales' && method === 'POST') return saveSale(body);
  if (head === 'documents') {
    if (second && method === 'DELETE') {
      const doc = db.docs.find((d) => d.id === id) || fail('المستند غير موجود');
      reverseDoc(doc);
      db.docs = db.docs.filter((d) => d !== doc);
      return { ok: true, number: doc.number, type_label: doc.type_label };
    }
    if (second) {
      const doc = db.docs.find((d) => d.id === id) || fail('المستند غير موجود');
      const same = db.docs.filter((d) => d.type === doc.type).map((d) => d.id).sort((a, b) => a - b);
      const at = same.indexOf(doc.id);
      return { ...doc, nav: { first_id: same[0], last_id: same.at(-1), prev_id: same[at - 1] ?? null, next_id: same[at + 1] ?? null, count: same.length, position: at + 1 } };
    }
    return listDocuments(url.searchParams);
  }
  if (head === 'items' && second === 'by-code') {
    const code = decodeURIComponent(third);
    const found = db.items.find((i) => i.code === code || i.barcodes.includes(code)) || fail('لا توجد مادة بهذا الكود');
    return fullItem(found.id);
  }

  if (head === 'items') {
    if (second === 'summary') {
      const ctx = context();
      const rows = db.items.map((i) => listRow(i, ctx));
      return {
        total: rows.length, active: rows.filter((r) => r.is_active).length,
        out_of_stock: rows.filter((r) => r.is_active && !r.is_service && r.qty_base <= 0).length,
        at_reorder: rows.filter((r) => r.is_active && r.reorder_level > 0 && r.stock_boxes <= r.reorder_level).length,
      };
    }
    if (!second && method === 'GET') {
      const q = (url.searchParams.get('q') || '').trim().toLowerCase();
      const status = url.searchParams.get('status') || 'active';
      const stock = url.searchParams.get('stock');
      const cat = Number(url.searchParams.get('category_id'));
      const sup = Number(url.searchParams.get('supplier_id'));
      const ctx = context();
      let rows = db.items.map((i) => listRow(i, ctx)).filter((r) =>
        (!q || r.name.toLowerCase().includes(q) || (r.scientific_name || '').toLowerCase().includes(q) || r.code.startsWith(q) || r.barcodes.some((b) => b.toLowerCase().startsWith(q))) &&
        (status === 'all' || (status === 'active' ? r.is_active : !r.is_active)) &&
        (!cat || r.category_id === cat) && (!sup || r.supplier_id === sup) &&
        (stock !== 'out' || (r.qty_base <= 0 && !r.is_service)) &&
        (stock !== 'low' || (r.reorder_level > 0 && r.stock_boxes <= r.reorder_level)));
      rows.sort((a, b) => a.name.localeCompare(b.name));
      const limit = Number(url.searchParams.get('limit')) || 50;
      const offset = Number(url.searchParams.get('offset')) || 0;
      return { total: rows.length, limit, offset, rows: rows.slice(offset, offset + limit) };
    }
    if (!second && method === 'POST') {
      const item = { id: db.nextId++, code: String(db.nextCode++), ...parseItem(body) };
      db.items.push(item);
      return fullItem(item.id);
    }
    if (third === 'alternatives') {
      const alt = Number(fourth);
      if (alt === id) fail('المادة لا تكون بديلاً لنفسها');
      db.alternatives = db.alternatives.filter((a) => !((a.item_id === id && a.alt_item_id === alt) || (a.item_id === alt && a.alt_item_id === id)));
      if (body.kind !== 'reset') db.alternatives.push({ item_id: id, alt_item_id: alt, kind: body.kind });
      return fullItem(id).alternatives;
    }
    const item = db.items.find((i) => i.id === id) || fail('المادة غير موجودة');
    if (method === 'GET') return fullItem(id);
    const hasLots = db.lots.some((l) => l.item_id === id);
    if (method === 'DELETE') {
      if (hasLots) fail('لا يمكن حذف مادة لها حركات. أوقفها من بطاقة المادة بدل حذفها.');
      db.items = db.items.filter((i) => i.id !== id);
      db.alternatives = db.alternatives.filter((a) => a.item_id !== id && a.alt_item_id !== id);
      return { ok: true };
    }
    const next = parseItem(body, id);
    const oldN = perBox(item);
    const newN = perBox(next);
    if (newN !== oldN && db.lots.some((l) => l.item_id === id && l.qty_base)) {
      if (newN % oldN !== 0) fail(`المادة لها رصيد محسوب على ${oldN} وحدة في العلبة. العدد الجديد يجب أن يكون من مضاعفاته، أو صفّر الرصيد أولاً.`, 'strips_per_box');
      for (const l of db.lots) if (l.item_id === id) l.qty_base *= newN / oldN;
    }
    if (next.strips_per_box !== item.strips_per_box || next.pills_per_strip !== item.pills_per_strip) item.retail_unit_unknown = 0;
    Object.assign(item, next);
    return fullItem(id);
  }
  fail('هذه الخاصية تعمل في البرنامج الفعلي على Replit، وليست في النسخة التجريبية.');
}

// ---------- المستندات (نسخة مبسطة من منطق الخادم) ----------
const DOC_PREFIX = { purchase: 'PUR', stock_in: 'IN', sale: 'SAL' };
const DOC_LABEL = { purchase: 'فاتورة مشتريات', stock_in: 'سند إدخال', sale: 'فاتورة مبيعات' };
const isoToday = () => new Date().toISOString().slice(0, 10);
const taxOf = (item) => db.taxes.find((t) => t.id === item.tax_id).rate_pct;

// لوحة المؤشرات محسوبة من بيانات النسخة التجريبية.
function dashboard() {
  const now = isoToday();
  const day = (n) => new Date(Date.now() + n * 86400000).toISOString().slice(0, 10);
  const sales = db.docs.filter((d) => d.type === 'sale');
  const sum = (docs) => {
    const total = docs.reduce((s, d) => s + d.total_fils, 0);
    const tax = docs.reduce((s, d) => s + (d.tax_fils || 0), 0);
    const cost = docs.reduce((s, d) => s + (d.cost_fils || 0), 0);
    const by = {};
    for (const d of docs) for (const p of d.payments || []) by[p.method] = (by[p.method] || 0) + p.amount_fils;
    return { invoices: docs.length, total_fils: total, tax_fils: tax, cost_fils: cost, returns_fils: 0, net_fils: total - tax, profit_fils: total - tax - cost, profit_with_tax_fils: total - cost,
      methods: Object.entries(by).map(([method, amount_fils]) => ({ method, amount_fils })) };
  };
  const item = (id) => db.items.find((i) => i.id === id);
  const lotRow = (l) => {
    const it = item(l.item_id);
    const b = l.qty_base / perBox(it);
    return { item_id: it.id, name: it.name, expiry: l.expiry, boxes: b, sale_fils: l.sale_fils, cost_value_fils: Math.round(b * l.cost_fils), days_left: Math.round((new Date(l.expiry) - new Date(now)) / 86400000) };
  };
  const live = db.lots.filter((l) => l.qty_base > 0 && l.expiry && item(l.item_id));
  const near = live.filter((l) => l.expiry >= now && l.expiry <= day(90)).map(lotRow).sort((a, b) => a.expiry.localeCompare(b.expiry));
  const expired = live.filter((l) => l.expiry < now).map(lotRow);
  const byDay = {};
  const top = {};
  for (const d of sales) {
    if (d.doc_date >= day(-13)) (byDay[d.doc_date] ||= { date: d.doc_date, invoices: 0, total_fils: 0 }, byDay[d.doc_date].invoices++, byDay[d.doc_date].total_fils += d.total_fils);
    for (const l of d.lines) {
      const it = item(l.item_id);
      if (!it) continue;
      top[it.id] ||= { id: it.id, name: it.name, boxes: 0, total_fils: 0 };
      top[it.id].boxes += l.qty_base / perBox(it);
      top[it.id].total_fils += l.total_fils || 0;
    }
  }
  const stockOf = (id) => db.lots.filter((l) => l.item_id === id).reduce((s, l) => s + l.qty_base, 0);
  const value = (rows) => ({ lots: rows.length, cost_fils: rows.reduce((s, r) => s + r.cost_value_fils, 0) });
  return {
    date: now, ai_enabled: false, today: sum(sales.filter((d) => d.doc_date === now)), month: sum(sales.filter((d) => d.doc_date >= `${now.slice(0, 7)}-01`)),
    days: Object.values(byDay).sort((a, b) => a.date.localeCompare(b.date)), top_items: Object.values(top).sort((a, b) => b.total_fils - a.total_fils).slice(0, 8),
    stock: { cost_fils: db.lots.reduce((s, l) => (item(l.item_id) ? s + Math.round((l.qty_base / perBox(item(l.item_id))) * l.cost_fils) : s), 0), items: new Set(db.lots.filter((l) => l.qty_base > 0).map((l) => l.item_id)).size },
    near_expiry: near.slice(0, 12), near_expiry_total: value(near), expired: expired.slice(0, 8), expired_total: value(expired),
    shortages: Object.values(top).filter((t) => stockOf(t.id) <= 0).map((t) => ({ item_id: t.id, name: t.name, sold_boxes: t.boxes })).slice(0, 8),
  };
}

// يعكس أثر المستند على المخزون قبل حذفه أو تعديله.
function reverseDoc(doc) {
  const incoming = doc.type !== 'sale';
  for (const l of doc.lines) {
    const lot = db.lots.find((x) => x.id === l.lot_id);
    if (!lot) continue;
    const qty = l.qty_base + (l.bonus_base || 0);
    if (incoming) {
      if (lot.qty_base < qty) fail(`بيع أو أُخرج من «${l.item_name}» بعد إدخالها بهذا السند، فلا يمكن حذفه أو تعديله.`);
      lot.qty_base -= qty;
    } else {
      lot.qty_base += qty;
    }
  }
}

// عند التعديل: يُعكس القديم ويُزال، ويأخذ الجديد رقمه.
function retireDoc(body, types) {
  if (!body.replace_id) return null;
  const old = db.docs.find((d) => d.id === Number(body.replace_id) && types.includes(d.type)) || fail('المستند المطلوب تعديله غير موجود');
  reverseDoc(old);
  db.docs = db.docs.filter((d) => d !== old);
  return old;
}

function nextDocNumber(type) {
  const seq = (db.seq[type] || 0) + 1;
  db.seq[type] = seq;
  return `${DOC_PREFIX[type]}-${String(seq).padStart(6, '0')}`;
}

function toBase(text, item, label, n, allowZero = false) {
  if (allowZero && (!text || Number(text) === 0)) return 0;
  const q = parseSaleQty(text) || fail(`السطر ${n}: ${label} غير صحيحة`);
  if (q.units >= perBox(item)) fail(`السطر ${n}: ${label} ${text} تتجاوز وحدات العلبة (${perBox(item)})`);
  return q.boxes * perBox(item) + q.units;
}

function savePurchase(body) {
  const old = retireDoc(body, ['purchase', 'stock_in']);
  const type = old ? old.type : body.type === 'stock_in' ? 'stock_in' : 'purchase';
  const supplierId = Number(body.supplier_id) || null;
  if (type === 'purchase' && !supplierId) fail('اختر المورد', 'supplier_id');
  const refNo = String(body.ref_no ?? '').trim() || null;
  if (type === 'purchase' && !refNo) fail('اكتب رقم فاتورة المورد', 'ref_no');
  const kind = type === 'stock_in' ? (body.stock_in_kind === 'loan' ? 'loan' : 'purchase') : null;
  if (kind === 'loan' && !supplierId) fail('اختر الصيدلية أو الجهة المُعيرة', 'supplier_id');
  const payMode = kind === 'loan' ? 'loan' : body.pay_mode === 'credit' ? 'credit' : 'cash';
  if (payMode === 'credit' && !supplierId) fail('الشراء بالذمم يحتاج مورداً', 'supplier_id');
  if (!body.lines?.length) fail('أضف مادة واحدة على الأقل');
  if (type === 'purchase') {
    const dup = db.docs.find((d) => d.type === 'purchase' && d.supplier_id === supplierId && d.ref_no === refNo);
    if (dup) fail(`رقم الفاتورة ${refNo} مسجّل لهذا المورد في السند ${dup.number}`, 'ref_no');
  }
  const lines = body.lines.map((raw, i) => {
    const n = i + 1;
    const item = db.items.find((x) => x.id === Number(raw.item_id)) || fail(`السطر ${n}: المادة غير موجودة`);
    if (!(raw.sale_fils > 0)) fail(`السطر ${n}: اكتب سعر البيع`);
    if (item.has_expiry && !raw.expiry) fail(`السطر ${n}: اكتب تاريخ انتهاء «${item.name}»`);
    return {
      item, qtyBase: toBase(raw.qty, item, 'الكمية', n), bonusBase: toBase(raw.bonus, item, 'البونص', n, true),
      cost: raw.cost_fils || 0, sale: raw.sale_fils, expiry: raw.expiry || null,
      discount_pct: Number(raw.discount_pct) || 0, discount_kind: raw.discount_kind === 'plain' ? 'plain' : 'bonus',
      tax_pct: type === 'purchase' ? (db.taxes.find((t) => t.id === Number(raw.tax_id))?.rate_pct ?? taxOf(item)) : 0,
      newTaxId: type === 'purchase' && db.taxes.some((t) => t.id === Number(raw.tax_id)) && Number(raw.tax_id) !== item.tax_id ? Number(raw.tax_id) : null,
    };
  });
  const calc = calcPurchase({
    lines: lines.map((l) => ({ qty: l.qtyBase / perBox(l.item), bonus: l.bonusBase / perBox(l.item), cost_fils: l.cost, discount_pct: l.discount_pct, discount_kind: l.discount_kind, tax_pct: l.tax_pct })),
    discount: body.discount,
  });
  const doc = {
    id: db.nextId++, type, type_label: DOC_LABEL[type], number: old ? old.number : nextDocNumber(type), doc_date: body.doc_date || isoToday(),
    discount_json: body.discount ? JSON.stringify(body.discount) : null,
    supplier_id: supplierId, supplier_name: nameOf('suppliers', supplierId), party_name: null, ref_no: refNo, pay_mode: payMode,
    due_date: null, stock_in_kind: kind, notes: String(body.notes ?? '').trim() || null, cost_fils: 0, payments: [],
    gross_fils: calc.gross_fils, line_discount_fils: calc.line_discount_fils, invoice_discount_fils: calc.invoice_discount_fils,
    net_fils: calc.net_fils, tax_fils: calc.tax_fils, total_fils: calc.total_fils,
    lines: lines.map((l, i) => {
      const c = calc.lines[i];
      const added = l.qtyBase + l.bonusBase;
      let lot = db.lots.find((x) => x.item_id === l.item.id && x.expiry === l.expiry && x.sale_fils === l.sale);
      if (lot) {
        lot.cost_fils = lot.qty_base > 0 ? Math.round((lot.cost_fils * lot.qty_base + c.unit_cost_fils * added) / (lot.qty_base + added)) : c.unit_cost_fils;
        lot.qty_base += added;
      } else {
        lot = { id: db.nextId++, item_id: l.item.id, expiry: l.expiry, cost_fils: c.unit_cost_fils, sale_fils: l.sale, qty_base: added };
        db.lots.push(lot);
      }
      Object.assign(l.item, { cost_fils: l.cost, sale_fils: l.sale });
      if (l.newTaxId) l.item.tax_id = l.newTaxId;
      if (supplierId && !l.item.supplier_id) l.item.supplier_id = supplierId;
      return {
        line_no: i + 1, item_id: l.item.id, lot_id: lot.id, item_name: l.item.name, expiry: l.expiry, qty_base: l.qtyBase, bonus_base: l.bonusBase,
        qty_text: stockText(l.qtyBase, perBox(l.item)), unit: null, price_fils: l.cost, sale_fils: l.sale, discount_pct: l.discount_pct,
        discount_kind: l.discount_kind,
        gross_fils: c.gross_fils, net_fils: c.net_fils, tax_fils: c.tax_fils, total_fils: c.total_fils,
      };
    }),
  };
  db.docs.push(doc);
  return doc;
}

function saveSale(body) {
  if (!body.lines?.length) fail('الفاتورة فارغة. أضف مادة أولاً.');
  const now = isoToday();
  const old = retireDoc(body, ['sale']);
  const lines = body.lines.map((raw, i) => {
    const n = i + 1;
    const item = db.items.find((x) => x.id === Number(raw.item_id)) || fail(`السطر ${n}: المادة غير موجودة`);
    if (!item.is_active) fail(`«${item.name}» مادة موقوفة`);
    const lot = db.lots.find((x) => x.id === Number(raw.lot_id) && x.item_id === item.id) || fail(`السطر ${n}: اختر تشغيلة «${item.name}»`);
    if (lot.expiry && lot.expiry < now) fail(`«${item.name}» منتهية الصلاحية (${lot.expiry}) ولا تُباع`);
    const q = parseSaleQty(raw.qty) || fail(`السطر ${n}: الكمية غير صحيحة`);
    const strips = Math.max(1, item.strips_per_box);
    const pills = Math.max(1, item.pills_per_strip);
    let unit = null;
    let unitPrice = null;
    let unitBase = 0;
    if (q.units > 0) {
      if (strips > 1 && pills > 1) unit = raw.unit === 'strip' ? 'strip' : 'pill';
      else if (pills > 1) unit = 'pill';
      else if (strips > 1) unit = 'strip';
      else fail(`«${item.name}» لا تُباع بالتجزئة. عرّف وحداتها في بطاقة المادة.`);
      unitPrice = unit === 'strip' ? item.strip_fils : item.pill_fils;
      unitBase = unit === 'strip' ? pills : 1;
      if (q.units >= (unit === 'strip' ? strips : strips * pills)) fail(`السطر ${n}: الوحدات تساوي علبة أو أكثر. اكتبها علباً.`);
      if (!unitPrice) fail(`«${item.name}» بلا سعر ${unit === 'strip' ? 'شريط' : 'حبة'}. حدده في بطاقة المادة.`);
    }
    const offer = item.offer_fils && item.offer_from <= now && item.offer_to >= now ? item.offer_fils : null;
    return { item, lot, q, unit, qtyBase: q.boxes * strips * pills + q.units * unitBase, box_fils: offer ?? lot.sale_fils, unit_fils: unitPrice, discount_pct: Number(raw.discount_pct) || 0, tax_pct: taxOf(item) };
  });
  const calc = calcSale({
    lines: lines.map((l) => ({ boxes: l.q.boxes, units: l.q.units, box_fils: l.box_fils, unit_fils: l.unit_fils, discount_pct: l.discount_pct, tax_pct: l.tax_pct })),
    discount: body.discount,
  });
  const partyName = String(body.party_name ?? '').trim() || null;
  const payments = body.payments?.length ? body.payments : [{ method: 'cash', amount_fils: calc.total_fils }];
  const paid = payments.reduce((sum, p) => sum + p.amount_fils, 0);
  if (paid !== calc.total_fils) fail(`مجموع الدفعات ${(paid / 1000).toFixed(3)} لا يساوي قيمة الفاتورة ${(calc.total_fils / 1000).toFixed(3)}`, 'payments');
  if (payments.some((p) => p.method === 'credit') && !partyName) fail('البيع بالذمم يحتاج اسم الحساب', 'party_name');
  const wanted = new Map();
  for (const l of lines) wanted.set(l.lot, (wanted.get(l.lot) || 0) + l.qtyBase);
  for (const [lot, qty] of wanted) {
    if (lot.qty_base < qty) {
      const item = db.items.find((x) => x.id === lot.item_id);
      fail(`رصيد «${item.name}» في هذه التشغيلة ${stockText(lot.qty_base, perBox(item))} لا يكفي`);
    }
  }
  const costs = lines.map((l) => Math.round((l.lot.cost_fils * l.qtyBase) / perBox(l.item)));
  for (const l of lines) l.lot.qty_base -= l.qtyBase;
  const doc = {
    id: db.nextId++, type: 'sale', type_label: DOC_LABEL.sale, number: old ? old.number : nextDocNumber('sale'), doc_date: old ? old.doc_date : now,
    discount_json: body.discount ? JSON.stringify(body.discount) : null, supplier_id: null, supplier_name: null,
    party_name: partyName, ref_no: null, pay_mode: payments.length > 1 ? 'split' : payments[0].method, due_date: null, stock_in_kind: null,
    notes: null, gross_fils: calc.gross_fils, line_discount_fils: calc.line_discount_fils, invoice_discount_fils: calc.invoice_discount_fils,
    net_fils: calc.total_fils - calc.tax_fils, tax_fils: calc.tax_fils, total_fils: calc.total_fils, cost_fils: costs.reduce((a, b) => a + b, 0), payments,
    lines: lines.map((l, i) => ({
      line_no: i + 1, item_id: l.item.id, lot_id: l.lot.id, item_name: l.item.name, expiry: l.lot.expiry, qty_base: l.qtyBase, bonus_base: 0, qty_text: formatSaleQty(l.q),
      unit: l.unit, price_fils: l.box_fils, unit_price_fils: l.unit_fils, discount_pct: l.discount_pct, gross_fils: calc.lines[i].gross_fils,
      net_fils: calc.lines[i].net_fils, tax_fils: calc.lines[i].tax_fils, total_fils: calc.lines[i].total_fils, cost_fils: costs[i],
    })),
  };
  db.docs.push(doc);
  return doc;
}

function listDocuments(params) {
  const types = (params.get('type') || '').split(',').filter(Boolean);
  const q = (params.get('q') || '').trim().toLowerCase();
  const from = params.get('from');
  const to = params.get('to');
  const rows = db.docs.filter((d) =>
    (!types.length || types.includes(d.type)) && (!from || d.doc_date >= from) && (!to || d.doc_date <= to) &&
    (!q || [d.number, d.ref_no, d.supplier_name, d.party_name].some((v) => v && String(v).toLowerCase().includes(q))))
    .sort((a, b) => b.id - a.id);
  const limit = Number(params.get('limit')) || 50;
  const offset = Number(params.get('offset')) || 0;
  return {
    total: rows.length, total_fils: rows.reduce((sum, d) => sum + d.total_fils, 0), limit, offset,
    rows: rows.slice(offset, offset + limit).map((d) => ({ ...d, line_count: d.lines.length, lines: undefined })),
  };
}

function systemAlerts() {
  const now = isoToday();
  const soon = new Date(Date.now() + 90 * 86400000).toISOString().slice(0, 10);
  const live = db.lots.filter((l) => l.qty_base > 0 && l.expiry);
  const expired = new Set(live.filter((l) => l.expiry < now).map((l) => l.item_id)).size;
  const expiring = new Set(live.filter((l) => l.expiry >= now && l.expiry <= soon).map((l) => l.item_id)).size;
  const ctx = context();
  const reorder = db.items.map((i) => listRow(i, ctx)).filter((r) => r.is_active && r.reorder_level > 0 && r.stock_boxes <= r.reorder_level).length;
  const alerts = [];
  if (expired) alerts.push({ level: 'error', text: `${expired} مادة لها رصيد منتهي الصلاحية. النظام يمنع بيعها.`, route: 'items' });
  if (expiring) alerts.push({ level: 'warning', text: `${expiring} مادة ينتهي رصيدها خلال 90 يوماً.`, route: 'items' });
  if (reorder) alerts.push({ level: 'warning', text: `${reorder} مادة وصلت حد الطلب.`, route: 'items' });
  return { alerts };
}

function salesToday() {
  const now = isoToday();
  const docs = db.docs.filter((d) => d.type === 'sale' && d.doc_date === now);
  const by = {};
  for (const d of docs) for (const p of d.payments) by[p.method] = (by[p.method] || 0) + p.amount_fils;
  return { date: now, count: docs.length, total_fils: docs.reduce((sum, d) => sum + d.total_fils, 0), methods: Object.entries(by).map(([method, amount_fils]) => ({ method, amount_fils })) };
}

async function request(method, path, body) {
  await ready;
  // لا معاملات في النسخة التجريبية: تُحفظ نسخة قبل كل تعديل وتُستعاد إن فشل، حتى لا يبقى أثر جزئي.
  const snapshot = method === 'GET' ? null : JSON.stringify(db);
  let result;
  try {
    result = handle(method, path, body);
  } catch (err) {
    if (snapshot) db = JSON.parse(snapshot);
    throw err;
  }
  if (method !== 'GET') persist();
  return JSON.parse(JSON.stringify(result));
}

export const api = {
  get: (path) => request('GET', path),
  post: (path, body) => request('POST', path, body),
  put: (path, body) => request('PUT', path, body),
  del: (path) => request('DELETE', path),
};

export const lookups = { taxes: [], categories: [], shelves: [], scientific_names: [], suppliers: [], settings: {} };

export async function refreshLookups() {
  Object.assign(lookups, await api.get('/api/lookups'));
  return lookups;
}

export async function resetDemo() {
  db = await freshData();
  persist();
}
