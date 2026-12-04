// بديل عن الخادم للنسخة التجريبية: نفس مسارات API لكن البيانات في المتصفح فقط.
// يُدمج في صفحة واحدة عبر scripts/build-demo.js ولا يُستخدم في البرنامج الفعلي.

export class ApiError extends Error {
  constructor(message, field = null, status = 400) {
    super(message);
    this.field = field;
    this.status = status;
  }
}

const STORE_KEY = 'pharmacy-demo-v2';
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
    db.settings = { pharmacy_name: String(body.pharmacy_name).trim(), price_round_fils: Number(body.price_round_fils) || 10 };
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
  fail('المسار غير موجود');
}

async function request(method, path, body) {
  await ready;
  const result = handle(method, path, body);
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
