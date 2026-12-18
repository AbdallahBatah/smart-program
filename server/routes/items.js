import { parseGs1, looseCodes } from '../../public/js/gs1.js';
import { canSeeCost } from '../context.js';
import { audit, getSetting, setSetting, tx } from '../db.js';
import { bad, notFound, intParam, readJson } from '../http.js';

export const LIST_SQL = `
  SELECT i.id, i.code, i.name, i.cost_fils, i.sale_fils, i.strips_per_box, i.pills_per_strip,
         i.reorder_level, i.is_active, i.is_controlled, i.is_service,
         sn.name AS scientific_name, c.name AS category_name, sh.name AS shelf_name,
         s.name AS supplier_name, t.rate_pct AS tax_pct,
         COALESCE(st.qty_base, 0) AS qty_base,
         st.nearest_expiry,
         (SELECT barcode FROM item_barcodes b WHERE b.item_id = i.id ORDER BY b.id LIMIT 1) AS barcode
  FROM items i
  LEFT JOIN suppliers s ON s.id = i.supplier_id
  JOIN tax_rates t ON t.id = i.tax_id
  LEFT JOIN scientific_names sn ON sn.id = i.scientific_id
  LEFT JOIN categories c ON c.id = i.category_id
  LEFT JOIN shelves sh ON sh.id = i.shelf_id
  LEFT JOIN (
    SELECT item_id, SUM(qty_base) AS qty_base,
           MIN(CASE WHEN qty_base > 0 THEN expiry END) AS nearest_expiry
    FROM lots GROUP BY item_id
  ) st ON st.item_id = i.id
`;

// يعرض الكمية بطريقة البرنامج القديم: الجزء الصحيح علب والكسر بالألف وحدات تجزئة (2.003 = علبتان و3 وحدات).
export function stockText(qtyBase, perBox) {
  const whole = Math.floor(qtyBase / perBox);
  const units = qtyBase - whole * perBox;
  return units ? (whole + units / 1000).toFixed(3) : String(whole);
}

// الرصيد بالعلب من الكمية بالوحدة الأساسية.
export function withStock(row) {
  const perBox = Math.max(1, row.strips_per_box) * Math.max(1, row.pills_per_strip);
  return { ...row, stock_boxes: row.qty_base / perBox, stock_text: stockText(row.qty_base, perBox) };
}

function optionalId(db, table, value, label) {
  if (value === null || value === undefined || value === '') return null;
  const id = Number(value);
  if (!Number.isInteger(id) || !db.prepare(`SELECT 1 FROM ${table} WHERE id = ?`).get(id)) {
    throw bad(`${label} غير موجود`);
  }
  return id;
}

function money(value, label, field, { required = false, allowZero = true } = {}) {
  if (value === null || value === undefined || value === '') {
    if (required) throw bad(`اكتب ${label}`, field);
    return null;
  }
  const n = Number(value);
  if (!Number.isInteger(n) || n < 0 || (!allowZero && n === 0)) throw bad(`${label} غير صحيح`, field);
  return n;
}

function count(value, label, field) {
  const n = Number(value);
  if (!Number.isInteger(n) || n < 1 || n > 10000) throw bad(`اكتب ${label} (1 أو أكثر)`, field);
  return n;
}

function dateOrNull(value, label, field) {
  if (!value) return null;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value) || Number.isNaN(Date.parse(value))) throw bad(`${label} غير صحيح`, field);
  return value;
}

const flag = (v) => (v === true || v === 1 || v === '1' ? 1 : 0);

// يتحقق من بيانات المادة ويعيدها جاهزة للحفظ.
function parseItem(db, body) {
  const name = String(body.name ?? '').trim();
  if (!name) throw bad('اكتب اسم المادة', 'name');
  if (name.length > 200) throw bad('اسم المادة طويل جداً', 'name');

  const supplier_id = optionalId(db, 'suppliers', body.supplier_id, 'المورد');
  const tax_id = optionalId(db, 'tax_rates', body.tax_id, 'فئة الضريبة');
  if (!tax_id) throw bad('اختر فئة الضريبة', 'tax_id');

  const strips_per_box = count(body.strips_per_box, 'عدد الأشرطة في العلبة', 'strips_per_box');
  const pills_per_strip = count(body.pills_per_strip, 'عدد الحبات في الشريط', 'pills_per_strip');

  const item = {
    name,
    scientific_id: optionalId(db, 'scientific_names', body.scientific_id, 'الاسم العلمي'),
    category_id: optionalId(db, 'categories', body.category_id, 'التصنيف'),
    shelf_id: optionalId(db, 'shelves', body.shelf_id, 'موقع الرف'),
    supplier_id,
    tax_id,
    cost_fils: money(body.cost_fils, 'سعر التكلفة', 'cost_fils') ?? 0,
    sale_fils: money(body.sale_fils, 'سعر البيع', 'sale_fils', { required: true, allowZero: false }),
    strips_per_box,
    pills_per_strip,
    strip_fils: strips_per_box > 1 ? money(body.strip_fils, 'سعر الشريط', 'strip_fils', { required: true, allowZero: false }) : null,
    pill_fils: pills_per_strip > 1 ? money(body.pill_fils, 'سعر الحبة', 'pill_fils', { required: true, allowZero: false }) : null,
    reorder_level: Math.max(0, Number(body.reorder_level) || 0),
    has_expiry: body.has_expiry === undefined ? 1 : flag(body.has_expiry),
    is_discountable: body.is_discountable === undefined ? 1 : flag(body.is_discountable),
    is_controlled: flag(body.is_controlled),
    is_service: flag(body.is_service),
    is_active: body.is_active === undefined ? 1 : flag(body.is_active),
    commission_pct: Math.max(0, Number(body.commission_pct) || 0),
    points: Math.max(0, Math.trunc(Number(body.points) || 0)),
    offer_fils: money(body.offer_fils, 'سعر العرض', 'offer_fils'),
    offer_from: dateOrNull(body.offer_from, 'بداية العرض', 'offer_from'),
    offer_to: dateOrNull(body.offer_to, 'نهاية العرض', 'offer_to'),
    usage_notes: String(body.usage_notes ?? '').trim() || null,
    notes: String(body.notes ?? '').trim() || null,
  };

  if (item.commission_pct > 100) throw bad('نسبة العمولة لا تتجاوز 100%', 'commission_pct');
  if (item.offer_fils) {
    if (!item.offer_from || !item.offer_to) throw bad('حدد بداية العرض ونهايته', 'offer_from');
    if (item.offer_to < item.offer_from) throw bad('نهاية العرض قبل بدايته', 'offer_to');
  } else {
    item.offer_fils = null;
    item.offer_from = null;
    item.offer_to = null;
  }

  const barcodes = [...new Set((body.barcodes ?? []).map((b) => String(b).trim()).filter(Boolean))];
  for (const b of barcodes) {
    if (b.length > 64) throw bad(`الباركود «${b}» طويل جداً`, 'barcodes');
  }
  return { item, barcodes };
}

function assertBarcodesFree(db, barcodes, itemId = null) {
  for (const b of barcodes) {
    const clash =
      db.prepare('SELECT i.name FROM item_barcodes bc JOIN items i ON i.id = bc.item_id WHERE bc.barcode = ? AND bc.item_id IS NOT ?').get(b, itemId) ||
      db.prepare('SELECT name FROM items WHERE code = ? AND id IS NOT ?').get(b, itemId);
    if (clash) throw bad(`الباركود «${b}» مستخدم للمادة «${clash.name}»`, 'barcodes');
  }
}

function nextItemCode(db) {
  let n = Number(getSetting(db, 'next_item_code', '20000001'));
  // يتخطى أي كود مستخدم كباركود أو كود مادة.
  while (
    db.prepare('SELECT 1 FROM items WHERE code = ?').get(String(n)) ||
    db.prepare('SELECT 1 FROM item_barcodes WHERE barcode = ?').get(String(n))
  ) n++;
  setSetting(db, 'next_item_code', n + 1);
  return String(n);
}

function saveBarcodes(db, itemId, barcodes) {
  db.prepare('DELETE FROM item_barcodes WHERE item_id = ?').run(itemId);
  const ins = db.prepare('INSERT INTO item_barcodes (item_id, barcode) VALUES (?, ?)');
  for (const b of barcodes) ins.run(itemId, b);
}

// البدائل: تلقائية بنفس الاسم العلمي، مع إضافة واستبعاد يدوي (بالاتجاهين).
function alternatives(db, item) {
  const manual = db
    .prepare(
      `SELECT CASE WHEN item_id = :id THEN alt_item_id ELSE item_id END AS other, kind
       FROM item_alternatives WHERE item_id = :id OR alt_item_id = :id`
    )
    .all({ id: item.id });
  const included = new Set(manual.filter((m) => m.kind === 'include').map((m) => m.other));
  const excluded = new Set(manual.filter((m) => m.kind === 'exclude').map((m) => m.other));

  const auto = item.scientific_id
    ? db.prepare('SELECT id FROM items WHERE scientific_id = ? AND id != ?').all(item.scientific_id, item.id).map((r) => r.id)
    : [];

  const ids = [...new Set([...auto, ...included])];
  if (!ids.length) return [];
  const rows = db
    .prepare(`${LIST_SQL} WHERE i.id IN (${ids.map(() => '?').join(',')}) ORDER BY i.name`)
    .all(...ids)
    .map(withStock);
  return rows.map((r) => ({
    ...r,
    source: included.has(r.id) ? 'manual' : 'auto',
    excluded: excluded.has(r.id) && !included.has(r.id),
  }));
}

export function loadItem(db, id) {
  const item = db.prepare('SELECT * FROM items WHERE id = ?').get(id);
  if (!item) throw notFound('المادة غير موجودة');
  const lots = db
    .prepare('SELECT id, expiry, cost_fils, sale_fils, qty_base, created_at FROM lots WHERE item_id = ? AND qty_base > 0 ORDER BY expiry IS NULL, expiry, id')
    .all(id);
  const perBox = Math.max(1, item.strips_per_box) * Math.max(1, item.pills_per_strip);
  const qty_base = lots.reduce((sum, l) => sum + l.qty_base, 0);
  const tax = db.prepare('SELECT rate_pct FROM tax_rates WHERE id = ?').get(item.tax_id);
  const sci = item.scientific_id ? db.prepare('SELECT name FROM scientific_names WHERE id = ?').get(item.scientific_id) : null;
  return {
    ...item,
    tax_pct: tax ? tax.rate_pct : 0,
    scientific_name: sci ? sci.name : null,
    barcodes: db.prepare('SELECT barcode FROM item_barcodes WHERE item_id = ? ORDER BY id').all(id).map((b) => b.barcode),
    lots: lots.map((l) => ({ ...l, qty_boxes: l.qty_base / perBox, qty_text: stockText(l.qty_base, perBox) })),
    qty_base,
    stock_boxes: qty_base / perBox,
    stock_text: stockText(qty_base, perBox),
    alternatives: alternatives(db, item),
  };
}

const COLUMNS = [
  'name', 'scientific_id', 'category_id', 'shelf_id', 'supplier_id', 'tax_id', 'cost_fils', 'sale_fils',
  'strips_per_box', 'pills_per_strip', 'strip_fils', 'pill_fils', 'reorder_level', 'has_expiry',
  'is_discountable', 'is_controlled', 'is_service', 'is_active', 'commission_pct', 'points',
  'offer_fils', 'offer_from', 'offer_to', 'usage_notes', 'notes',
];

export function registerItems(router, db) {
  router.get('/api/items', ({ query }) => {
    const where = [];
    const args = {};
    const q = (query.get('q') || '').trim();
    if (q) {
      where.push(`(i.name LIKE :like OR i.code LIKE :prefix OR sn.name LIKE :like
        OR EXISTS (SELECT 1 FROM item_barcodes b WHERE b.item_id = i.id AND b.barcode LIKE :prefix))`);
      args.like = `%${q.replace(/[%_]/g, '\\$&')}%`;
      args.prefix = `${q.replace(/[%_]/g, '\\$&')}%`;
    }
    for (const [param, column] of [['category_id', 'i.category_id'], ['supplier_id', 'i.supplier_id'], ['tax_id', 'i.tax_id']]) {
      const v = Number(query.get(param));
      if (Number.isInteger(v) && v > 0) {
        where.push(`${column} = :${param}`);
        args[param] = v;
      }
    }
    const status = query.get('status') || 'active';
    if (status === 'active') where.push('i.is_active = 1');
    if (status === 'inactive') where.push('i.is_active = 0');

    const stock = query.get('stock');
    const perBox = '(MAX(1, i.strips_per_box) * MAX(1, i.pills_per_strip))';
    if (stock === 'out') where.push('COALESCE(st.qty_base, 0) <= 0 AND i.is_service = 0');
    if (stock === 'low') where.push(`i.reorder_level > 0 AND COALESCE(st.qty_base, 0) * 1.0 / ${perBox} <= i.reorder_level`);
    if (stock === 'in') where.push('COALESCE(st.qty_base, 0) > 0');

    const limit = Math.min(200, Math.max(1, Number(query.get('limit')) || 50));
    const offset = Math.max(0, Number(query.get('offset')) || 0);
    const clause = where.length ? `WHERE ${where.join(' AND ')}` : '';
    // LIKE مع ESCAPE حتى لا تُفسَّر % و _ في نص البحث كرموز.
    const sql = `${LIST_SQL} ${clause}`.replaceAll('LIKE :like', "LIKE :like ESCAPE '\\'").replaceAll('LIKE :prefix', "LIKE :prefix ESCAPE '\\'");

    const { total } = db.prepare(`SELECT COUNT(*) AS total FROM (${sql})`).get(args);
    // شاشة البيع: المواد التي لها رصيد أولاً ثم الباقي، وكل مجموعة بالاسم.
    const order = query.get('stock_first') === '1' ? 'CASE WHEN COALESCE(st.qty_base, 0) > 0 THEN 0 ELSE 1 END, i.name COLLATE NOCASE' : 'i.name COLLATE NOCASE';
    const rows = db.prepare(`${sql} ORDER BY ${order} LIMIT ${limit} OFFSET ${offset}`).all(args).map(withStock);
    return { total, limit, offset, rows };
  });

  router.get('/api/items/summary', () => {
    const perBox = '(MAX(1, i.strips_per_box) * MAX(1, i.pills_per_strip))';
    return db
      .prepare(
        `SELECT
           COUNT(*) AS total,
           SUM(i.is_active) AS active,
           SUM(CASE WHEN i.is_active = 1 AND i.is_service = 0 AND COALESCE(st.q, 0) <= 0 THEN 1 ELSE 0 END) AS out_of_stock,
           SUM(CASE WHEN i.is_active = 1 AND i.reorder_level > 0 AND COALESCE(st.q, 0) * 1.0 / ${perBox} <= i.reorder_level THEN 1 ELSE 0 END) AS at_reorder
         FROM items i
         LEFT JOIN (SELECT item_id, SUM(qty_base) AS q FROM lots GROUP BY item_id) st ON st.item_id = i.id`
      )
      .get();
  });

  // ربط باركود جديد بمادة موجودة (مثلاً رقم المنتج المقروء من رمز العبوة ولم يكن معرَّفاً).
  router.post('/api/items/:id/barcodes', async ({ req, params }) => {
    const id = intParam(params.id);
    if (!db.prepare('SELECT 1 FROM items WHERE id = ?').get(id)) throw notFound('المادة غير موجودة');
    const barcode = String((await readJson(req)).barcode ?? '').trim();
    if (!barcode || barcode.length > 64) throw bad('الباركود غير صحيح', 'barcode');
    assertBarcodesFree(db, [barcode], id);
    if (!db.prepare('SELECT 1 FROM item_barcodes WHERE item_id = ? AND barcode = ?').get(id, barcode)) {
      db.prepare('INSERT INTO item_barcodes (item_id, barcode) VALUES (?, ?)').run(id, barcode);
      audit(db, { entity: 'items', entityId: id, action: 'add_barcode', after: { barcode } });
    }
    return loadItem(db, id);
  });

  // مطابقة تامة لكود المادة أو أحد باركوداتها (قراءة الباركود في البيع والشراء).
  router.get('/api/items/by-code/:code', ({ params }) => {
    const code = String(params.code).trim();
    const find = (c) =>
      db.prepare('SELECT item_id AS id FROM item_barcodes WHERE barcode = ?').get(c) ||
      db.prepare('SELECT id FROM items WHERE code = ?').get(c);
    let row = find(code);
    // رمز GS1 (DataMatrix أو QR على العبوة): المادة برقم GTIN، ومعه تاريخ الانتهاء والتشغيلة والتسلسلي.
    let scan = null;
    if (!row) {
      scan = parseGs1(code);
      for (const c of scan ? scan.codes : looseCodes(code)) { row = find(c); if (row) break; }
    }
    if (!row) throw notFound(scan ? `لا مادة معرَّفة بالباركود ${scan.codes[scan.codes.length - 1]} (من رمز العبوة). أضف هذا الباركود إلى بطاقة المادة.` : 'لا توجد مادة بهذا الكود');
    const item = loadItem(db, row.id);
    return scan ? { ...item, scan: { expiry: scan.expiry || null, batch: scan.batch || null, serial: scan.serial || null, produced: scan.produced || null, gtin: scan.gtin, batch_guess: !!scan.batch_guess } } : item;
  });

  router.get('/api/items/:id', ({ params }) => loadItem(db, intParam(params.id)));

  router.post('/api/items', async ({ req }) => {
    const { item, barcodes } = parseItem(db, await readJson(req));
    const id = tx(db, () => {
      assertBarcodesFree(db, barcodes);
      const code = nextItemCode(db);
      const cols = ['code', ...COLUMNS];
      const { lastInsertRowid } = db
        .prepare(`INSERT INTO items (${cols.join(', ')}) VALUES (${cols.map(() => '?').join(', ')})`)
        .run(code, ...COLUMNS.map((c) => item[c]));
      const newId = Number(lastInsertRowid);
      saveBarcodes(db, newId, barcodes);
      audit(db, { entity: 'items', entityId: newId, action: 'create', after: { code, ...item, barcodes } });
      return newId;
    });
    return loadItem(db, id);
  });

  router.put('/api/items/:id', async ({ req, params }) => {
    const id = intParam(params.id);
    const before = db.prepare('SELECT * FROM items WHERE id = ?').get(id);
    if (!before) throw notFound('المادة غير موجودة');
    const body = await readJson(req);
    // من لا يرى الكلفة لا يغيّرها: تبقى كما هي مهما أرسل المتصفح.
    if (!canSeeCost()) body.cost_fils = before.cost_fils;
    const { item, barcodes } = parseItem(db, body);

    // الكميات مخزنة بأصغر وحدة. تغيير التعبئة مع وجود رصيد مسموح فقط إذا بقي عدد الوحدات في العلبة
    // كما هو أو تضاعف (مثل 3 وحدات تصبح 3 أشرطة × 10 حبات)، فتُضرب الأرصدة بنفس المعامل.
    const packagingChanged = item.strips_per_box !== before.strips_per_box || item.pills_per_strip !== before.pills_per_strip;
    const oldPerBox = before.strips_per_box * before.pills_per_strip;
    const newPerBox = item.strips_per_box * item.pills_per_strip;
    let scale = 1;
    if (packagingChanged && newPerBox !== oldPerBox) {
      const { n } = db.prepare('SELECT COUNT(*) AS n FROM lots WHERE item_id = ? AND qty_base != 0').get(id);
      if (n > 0) {
        if (newPerBox % oldPerBox !== 0) {
          throw bad(`المادة لها رصيد محسوب على ${oldPerBox} وحدة في العلبة. العدد الجديد يجب أن يكون من مضاعفاته، أو صفّر الرصيد أولاً.`, 'strips_per_box');
        }
        scale = newPerBox / oldPerBox;
      }
    }

    tx(db, () => {
      assertBarcodesFree(db, barcodes, id);
      if (scale !== 1) db.prepare('UPDATE lots SET qty_base = qty_base * ? WHERE item_id = ?').run(scale, id);
      if (packagingChanged) db.prepare('UPDATE items SET retail_unit_unknown = 0 WHERE id = ?').run(id);
      db.prepare(`UPDATE items SET ${COLUMNS.map((c) => `${c} = ?`).join(', ')}, updated_at = datetime('now') WHERE id = ?`).run(
        ...COLUMNS.map((c) => item[c]), id
      );
      const oldBarcodes = db.prepare('SELECT barcode FROM item_barcodes WHERE item_id = ? ORDER BY id').all(id).map((b) => b.barcode);
      saveBarcodes(db, id, barcodes);
      audit(db, { entity: 'items', entityId: id, action: 'update', before: { ...before, barcodes: oldBarcodes }, after: { ...item, barcodes } });
    });
    return loadItem(db, id);
  });

  router.delete('/api/items/:id', ({ params }) => {
    const id = intParam(params.id);
    const before = db.prepare('SELECT * FROM items WHERE id = ?').get(id);
    if (!before) throw notFound('المادة غير موجودة');
    const { n } = db.prepare('SELECT COUNT(*) AS n FROM lots WHERE item_id = ?').get(id);
    if (n > 0) throw bad('لا يمكن حذف مادة لها حركات. أوقفها من بطاقة المادة بدل حذفها.');
    tx(db, () => {
      db.prepare('DELETE FROM items WHERE id = ?').run(id);
      audit(db, { entity: 'items', entityId: id, action: 'delete', before });
    });
    return { ok: true };
  });

  // إضافة بديل يدوي أو استبعاد بديل تلقائي أو إلغاء التعديل اليدوي.
  router.put('/api/items/:id/alternatives/:alt', async ({ req, params }) => {
    const id = intParam(params.id);
    const alt = intParam(params.alt);
    if (id === alt) throw bad('المادة لا تكون بديلاً لنفسها');
    for (const x of [id, alt]) {
      if (!db.prepare('SELECT 1 FROM items WHERE id = ?').get(x)) throw notFound('المادة غير موجودة');
    }
    const { kind } = await readJson(req);
    if (!['include', 'exclude', 'reset'].includes(kind)) throw bad('نوع التعديل غير صحيح');
    tx(db, () => {
      db.prepare('DELETE FROM item_alternatives WHERE (item_id = ? AND alt_item_id = ?) OR (item_id = ? AND alt_item_id = ?)').run(id, alt, alt, id);
      if (kind !== 'reset') {
        db.prepare('INSERT INTO item_alternatives (item_id, alt_item_id, kind) VALUES (?, ?, ?)').run(id, alt, kind);
      }
      audit(db, { entity: 'item_alternatives', entityId: id, action: kind, after: { alt_item_id: alt } });
    });
    return loadItem(db, id).alternatives;
  });
}
