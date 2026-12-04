// الجرد والجرد العشوائي، دمج مادتين، وتعديل الأسعار بالجملة.
import { audit, tx, getSetting } from '../db.js';
import { bad, notFound, intParam, readJson } from '../http.js';
import { insertDocument } from './vouchers.js';
import { loadDocument } from './documents.js';
import { stockText } from './items.js';

const PER_BOX = '(MAX(1, i.strips_per_box) * MAX(1, i.pills_per_strip))';
const LOT_ROW = `SELECT l.id AS lot_id, l.item_id, i.name, i.code, sh.name AS shelf, l.expiry, l.qty_base, l.cost_fils, l.sale_fils, ${PER_BOX} AS per_box
                 FROM lots l JOIN items i ON i.id = l.item_id LEFT JOIN shelves sh ON sh.id = i.shelf_id`;
const withText = (r) => ({ ...r, qty_text: stockText(r.qty_base, r.per_box) });

// «2.003» = علبتان و3 وحدات. الصفر مقبول في الجرد.
function countedBase(text, perBox, n) {
  const v = Number(String(text).replace(',', '.'));
  if (!Number.isFinite(v) || v < 0) throw bad(`السطر ${n}: الكمية المعدودة غير صحيحة`);
  const boxes = Math.floor(v + 1e-9);
  const units = Math.round((v - boxes) * 1000);
  if (units >= perBox && perBox > 1) throw bad(`السطر ${n}: الوحدات ${units} تساوي علبة أو أكثر`);
  if (units && perBox === 1) throw bad(`السطر ${n}: هذه المادة لا تُباع بالتجزئة، اكتب عدد العلب فقط`);
  return boxes * perBox + units;
}

export function registerStock(router, db) {
  // تشغيلات مادة للجرد (ذات الرصيد، وإن لم يوجد فآخر تشغيلة).
  router.get('/api/stocktake/lots', ({ query }) => {
    const itemId = Number(query.get('item_id'));
    let rows = db.prepare(`${LOT_ROW} WHERE l.item_id = ? AND l.qty_base > 0 ORDER BY l.expiry`).all(itemId);
    if (!rows.length) rows = db.prepare(`${LOT_ROW} WHERE l.item_id = ? ORDER BY l.id DESC LIMIT 1`).all(itemId);
    return rows.map(withText);
  });

  // جرد عشوائي: عينة من التشغيلات التي لها رصيد.
  router.get('/api/stocktake/random', ({ query }) => {
    const n = Math.min(Math.max(Number(query.get('n')) || 20, 1), 200);
    return db.prepare(`${LOT_ROW} WHERE l.qty_base > 0 AND i.is_active = 1 ORDER BY RANDOM() LIMIT ?`).all(n).map(withText);
  });

  // حفظ الجرد: يضبط رصيد كل تشغيلة على المعدود ويسجل الفرق في سند جرد.
  router.post('/api/stocktake', async ({ req }) => {
    const body = await readJson(req);
    if (!Array.isArray(body.lines) || !body.lines.length) throw bad('أضف مادة واحدة على الأقل إلى الجرد.');
    const seen = new Set();
    const id = tx(db, () => {
      const lines = body.lines.map((raw, idx) => {
        const lot = db.prepare(`${LOT_ROW} WHERE l.id = ?`).get(Number(raw.lot_id));
        if (!lot) throw bad(`السطر ${idx + 1}: التشغيلة غير موجودة`);
        if (seen.has(lot.lot_id)) throw bad(`السطر ${idx + 1}: «${lot.name}» مكررة في الجرد`);
        seen.add(lot.lot_id);
        const counted = countedBase(raw.counted, lot.per_box, idx + 1);
        const diff = counted - lot.qty_base;
        const value = Math.round((diff / lot.per_box) * lot.cost_fils);
        if (diff) db.prepare('UPDATE lots SET qty_base = ? WHERE id = ?').run(counted, lot.lot_id);
        return { item_id: lot.item_id, lot_id: lot.lot_id, expiry: lot.expiry, qty_base: diff, qty_text: `${stockText(lot.qty_base, lot.per_box)} ← ${stockText(counted, lot.per_box)}`, price_fils: lot.cost_fils, total_fils: value, cost_fils: value };
      });
      const total = lines.reduce((s, l) => s + l.total_fils, 0);
      return insertDocument(db, {
        type: 'stocktake', pay_mode: 'none', reason: body.random ? 'random' : 'full', notes: String(body.notes ?? '').trim() || null,
        gross_fils: total, net_fils: total, tax_fils: 0, total_fils: total, cost_fils: total, lines,
      });
    });
    return loadDocument(db, id);
  });

  // دمج مادة مكررة في مادة أخرى: تنتقل الأرصدة والحركات والباركودات، وتُحذف المكررة.
  router.post('/api/items/:id/merge', async ({ req, params }) => {
    const fromId = intParam(params.id);
    const body = await readJson(req);
    const intoId = Number(body.into_id);
    const get = (id) => db.prepare(`SELECT i.id, i.name, ${PER_BOX} AS per_box FROM items i WHERE i.id = ?`).get(id);
    const from = get(fromId);
    const into = get(intoId);
    if (!from || !into) throw notFound('المادة غير موجودة');
    if (fromId === intoId) throw bad('اختر مادة أخرى للدمج فيها.');
    if (from.per_box !== into.per_box) throw bad(`لا يمكن الدمج: «${from.name}» علبتها ${from.per_box} وحدة و«${into.name}» ${into.per_box} وحدة. وحّد التجزئة أولاً.`);
    tx(db, () => {
      db.prepare('UPDATE lots SET item_id = ? WHERE item_id = ?').run(intoId, fromId);
      db.prepare('UPDATE document_lines SET item_id = ? WHERE item_id = ?').run(intoId, fromId);
      db.prepare('UPDATE item_barcodes SET item_id = ? WHERE item_id = ?').run(intoId, fromId);
      db.prepare('DELETE FROM item_alternatives WHERE item_id = ? OR alt_item_id = ?').run(fromId, fromId);
      db.prepare('DELETE FROM items WHERE id = ?').run(fromId);
      audit(db, { entity: 'items', entityId: intoId, action: 'merge', before: { id: fromId, name: from.name }, after: { id: intoId, name: into.name } });
    });
    return { ok: true, into_id: intoId, name: into.name };
  });

  // تعديل أسعار البيع بالجملة بنسبة مئوية. apply=false معاينة فقط.
  router.post('/api/items/bulk-price', async ({ req }) => {
    const body = await readJson(req);
    const pct = Number(body.pct);
    if (!Number.isFinite(pct) || pct === 0 || pct < -50 || pct > 100) throw bad('اكتب نسبة بين -50 و100، وليست صفراً.', 'pct');
    const supplier = Number(body.supplier_id) || 0;
    const category = Number(body.category_id) || 0;
    const tax = Number(body.tax_id) || 0;
    if (!supplier && !category && !tax && !body.all) throw bad('اختر مورداً أو تصنيفاً أو فئة ضريبة، أو اختر «كل المواد».');
    const where = `is_active = 1 AND sale_fils > 0 AND (${supplier} = 0 OR supplier_id = ${supplier}) AND (${category} = 0 OR category_id = ${category}) AND (${tax} = 0 OR tax_id = ${tax})`;
    const step = Number(getSetting(db, 'price_round_fils', '10')) || 1;
    const next = `CAST(ROUND(sale_fils * (1 + ${pct} / 100.0) / ${step}) * ${step} AS INTEGER)`;
    const count = db.prepare(`SELECT COUNT(*) AS n FROM items WHERE ${where}`).get().n;
    const sample = db.prepare(`SELECT name, sale_fils AS old_fils, ${next} AS new_fils FROM items WHERE ${where} ORDER BY name LIMIT 8`).all();
    if (!body.apply) return { applied: false, count, sample };
    tx(db, () => {
      // التشغيلات التي سعرها يساوي سعر المادة تتبعها. التي بسعر مختلف (شراء بسعر قديم) تُعدَّل بالنسبة نفسها.
      db.prepare(`UPDATE lots SET sale_fils = CAST(ROUND(sale_fils * (1 + ${pct} / 100.0) / ${step}) * ${step} AS INTEGER) WHERE qty_base > 0 AND item_id IN (SELECT id FROM items WHERE ${where})`).run();
      db.prepare(`UPDATE items SET sale_fils = ${next} WHERE ${where}`).run();
      audit(db, { entity: 'items', action: 'bulk-price', after: { pct, supplier, category, tax, count } });
    });
    return { applied: true, count, sample };
  });

  // ---------- دمج الموردين المكررين ----------
  // تطبيع الاسم لاكتشاف المكرر: بلا نقاط ومسافات و«ال» التعريف، وتوحيد الألف والتاء المربوطة والياء.
  const norm = (name) => String(name).toLowerCase().replace(/[أإآ]/g, 'ا').replace(/ة/g, 'ه').replace(/ى/g, 'ي').replace(/[^\p{L}\p{N}]/gu, '').replace(/^ال/, '').replace(/(شركه|مستودع|ادويه|مؤسسه)/g, (m) => m);
  router.get('/api/suppliers/duplicates', () => {
    const rows = db.prepare(`SELECT s.id, s.name, (SELECT COUNT(*) FROM items WHERE supplier_id = s.id) AS items, (SELECT COUNT(*) FROM documents WHERE supplier_id = s.id) AS docs FROM suppliers s ORDER BY s.name`).all();
    const groups = new Map();
    for (const r of rows) { const k = norm(r.name); if (k) groups.set(k, [...(groups.get(k) || []), r]); }
    return [...groups.values()].filter((g) => g.length > 1);
  });

  router.post('/api/suppliers/:id/merge', async ({ req, params }) => {
    const fromId = intParam(params.id);
    const intoId = Number((await readJson(req)).into_id);
    const get = (id) => db.prepare('SELECT id, name FROM suppliers WHERE id = ?').get(id);
    const from = get(fromId);
    const into = get(intoId);
    if (!from || !into) throw notFound('المورد غير موجود');
    if (fromId === intoId) throw bad('اختر مورداً آخر للدمج فيه.');
    // رقم فاتورة المورد لا يتكرر لمورد واحد: إن تكرر بين الاثنين يتعذر الدمج حتى يُصحَّح.
    const clash = db.prepare(`SELECT a.ref_no FROM documents a JOIN documents b ON b.ref_no = a.ref_no WHERE a.supplier_id = ? AND b.supplier_id = ? AND a.type = 'purchase' AND b.type = 'purchase'
                              AND a.status = 'posted' AND b.status = 'posted' AND a.legacy = 0 AND b.legacy = 0 AND a.ref_no IS NOT NULL LIMIT 1`).get(fromId, intoId);
    if (clash) throw bad(`للموردَين فاتورة بالرقم نفسه (${clash.ref_no}). صحّح رقم إحداهما ثم ادمج.`);
    tx(db, () => {
      for (const t of ['items', 'documents', 'cash_vouchers', 'cheques']) db.prepare(`UPDATE ${t} SET supplier_id = ? WHERE supplier_id = ?`).run(intoId, fromId);
      const open = db.prepare("SELECT COALESCE(SUM(amount_fils), 0) AS v, MIN(as_of) AS d FROM account_openings WHERE kind = 'supplier' AND supplier_id IN (?, ?)").get(fromId, intoId);
      db.prepare("DELETE FROM account_openings WHERE kind = 'supplier' AND supplier_id IN (?, ?)").run(fromId, intoId);
      if (open.v) db.prepare("INSERT INTO account_openings (kind, supplier_id, amount_fils, as_of) VALUES ('supplier', ?, ?, ?)").run(intoId, open.v, open.d);
      db.prepare('DELETE FROM suppliers WHERE id = ?').run(fromId);
      audit(db, { entity: 'suppliers', entityId: intoId, action: 'merge', before: from, after: into });
    });
    return { ok: true, into_id: intoId, name: into.name };
  });

  // ---------- تعديل التجزئة بالجملة ----------
  router.get('/api/retail-items', ({ query }) => {
    const q = `%${(query.get('q') || '').trim()}%`;
    const supplier = Number(query.get('supplier_id')) || 0;
    const missing = query.get('missing') === '1';
    return db.prepare(
      `SELECT i.id, i.name, i.sale_fils, i.strips_per_box, i.pills_per_strip, i.strip_fils, i.pill_fils, i.retail_unit_unknown,
              COALESCE((SELECT SUM(qty_base) FROM lots WHERE item_id = i.id), 0) AS qty_base
       FROM items i WHERE i.is_active = 1 AND (i.strips_per_box > 1 OR i.pills_per_strip > 1) AND i.name LIKE ? AND (? = 0 OR i.supplier_id = ?)
         AND (? = 0 OR (i.strips_per_box > 1 AND COALESCE(i.strip_fils, 0) = 0) OR (i.pills_per_strip > 1 AND COALESCE(i.pill_fils, 0) = 0))
       ORDER BY COALESCE((SELECT SUM(qty_base) FROM lots WHERE item_id = i.id), 0) > 0 DESC, i.name LIMIT 300`).all(q, supplier, supplier, missing ? 1 : 0);
  });

  router.post('/api/retail-items', async ({ req }) => {
    const rows = (await readJson(req)).rows;
    if (!Array.isArray(rows) || !rows.length) throw bad('لا تعديلات للحفظ.');
    const upd = db.prepare('UPDATE items SET strip_fils = ?, pill_fils = ? WHERE id = ?');
    const n = tx(db, () => {
      let count = 0;
      for (const r of rows.slice(0, 2000)) {
        const strip = Math.round(Number(r.strip_fils) || 0);
        const pill = Math.round(Number(r.pill_fils) || 0);
        if (strip < 0 || pill < 0) throw bad('سعر التجزئة لا يكون سالباً');
        count += upd.run(strip || null, pill || null, Number(r.id)).changes;
      }
      audit(db, { entity: 'items', action: 'bulk-retail', after: { count } });
      return count;
    });
    return { ok: true, count: n };
  });
}
