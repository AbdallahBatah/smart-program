import { audit, tx } from '../db.js';
import { bad, notFound, intParam, readJson } from '../http.js';
import { calcSale, parseSaleQty } from '../../public/js/docs-calc.js';
import { nextNumber, loadDocument, TYPE_LABEL } from './documents.js';
import { stockText } from './items.js';
import { seesAllShifts, shiftSince } from '../shift.js';

// أسباب سند الإخراج وسند الإتلاف: تظهر مستقلة في التقارير.
export const REASONS = {
  stock_out: { owner: 'سحوبات المالك', loan_out: 'إعارة لصيدلية', loan_return: 'رد إعارة', sample: 'عينات وهدايا', correction: 'تصحيح مخزون' },
  dispose: { expired: 'منتهي الصلاحية', damaged: 'تالف أو مكسور', recalled: 'مسحوب من السوق', other: 'سبب آخر' },
};
const IN_TYPES = ['purchase', 'stock_in', 'sale_return'];
const SALE_METHODS = ['cash', 'card', 'cliq', 'wallet', 'credit'];
const today = () => new Date().toISOString().slice(0, 10);
const perBoxOf = (item) => Math.max(1, item.strips_per_box) * Math.max(1, item.pills_per_strip);
const loadItem = (db, id) =>
  db.prepare('SELECT i.*, t.rate_pct AS tax_pct FROM items i JOIN tax_rates t ON t.id = i.tax_id WHERE i.id = ?').get(Number(id));

// الكمية 2.003 إلى أصغر وحدة. الكسر يعني أصغر وحدة تجزئة.
function toBase(text, item, n) {
  const q = parseSaleQty(text);
  if (!q) throw bad(`السطر ${n}: الكمية غير صحيحة`);
  const perBox = perBoxOf(item);
  if (q.units >= perBox) throw bad(`السطر ${n}: الكمية ${text} تتجاوز وحدات العلبة (${perBox})`);
  return q.boxes * perBox + q.units;
}

export function insertDocument(db, d) {
  const { seq, number } = nextNumber(db, d.type);
  const { lastInsertRowid } = db
    .prepare(
      `INSERT INTO documents (type, number, seq, doc_date, doc_time, supplier_id, party_name, pay_mode, reason, source_document_id,
         gross_fils, invoice_discount_fils, net_fils, tax_fils, total_fils, cost_fils, notes, user_name)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    )
    .run(
      d.type, number, seq, today(), new Date().toTimeString().slice(0, 8), d.supplier_id ?? null, d.party_name ?? null, d.pay_mode, d.reason ?? null,
      d.source_document_id ?? null, d.gross_fils, d.invoice_discount_fils ?? 0, d.net_fils, d.tax_fils, d.total_fils, d.cost_fils ?? 0,
      d.notes ?? null, d.user_name ?? null
    );
  const id = Number(lastInsertRowid);
  const insertLine = db.prepare(
    `INSERT INTO document_lines (document_id, line_no, item_id, lot_id, expiry, qty_base, qty_text, unit, price_fils, unit_price_fils,
       gross_fils, net_fils, tax_pct, tax_fils, total_fils, cost_fils, source_line_id)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  );
  d.lines.forEach((l, i) =>
    insertLine.run(
      id, i + 1, l.item_id, l.lot_id, l.expiry ?? null, l.qty_base, l.qty_text, l.unit ?? null, l.price_fils, l.unit_price_fils ?? null,
      l.total_fils, l.net_fils ?? l.total_fils, l.tax_pct ?? 0, l.tax_fils ?? 0, l.total_fils, l.cost_fils ?? 0, l.source_line_id ?? null
    )
  );
  audit(db, { user: d.user_name, entity: 'documents', entityId: id, action: 'create', after: { type: d.type, number, total_fils: d.total_fils, lines: d.lines.length } });
  return id;
}

export function registerVouchers(router, db) {
  router.get('/api/voucher-reasons', () => REASONS);

  // ---------- مرتجع بيع: مرتبط بفاتورة (source_id) أو حر ----------
  router.post('/api/sale-returns', async ({ req }) => {
    const body = await readJson(req);
    if (!Array.isArray(body.lines) || !body.lines.length) throw bad('حدد المواد المرتجعة');
    const method = SALE_METHODS.includes(body.pay_mode) ? body.pay_mode : 'cash';
    const partyName = String(body.party_name ?? '').trim() || null;
    if (method === 'credit' && !partyName) throw bad('المرتجع على الذمم يحتاج اسم الحساب', 'party_name');

    const id = tx(db, () => {
      let source = null;
      let lines;
      if (body.source_id) {
        source = db.prepare("SELECT * FROM documents WHERE id = ? AND type = 'sale' AND status = 'posted'").get(Number(body.source_id));
        if (!source) throw notFound('فاتورة البيع الأصلية غير موجودة');
        // ما دفعه الزبون فعلاً قد يقل عن مجموع السطور (خصم على الفاتورة أو تحمّل تأمين في فواتير الأرشيف)،
        // فيُرد المبلغ بنسبة المدفوع لا بسعر القائمة.
        const { line_sum } = db.prepare('SELECT COALESCE(SUM(total_fils), 0) AS line_sum FROM document_lines WHERE document_id = ?').get(source.id);
        const paidFactor = line_sum > 0 ? Math.min(1, source.total_fils / line_sum) : 1;
        lines = body.lines.map((raw, i) => {
          const n = i + 1;
          const orig = db.prepare('SELECT * FROM document_lines WHERE id = ? AND document_id = ?').get(Number(raw.source_line_id), source.id);
          if (!orig) throw bad(`السطر ${n}: ليس من سطور الفاتورة ${source.number}`);
          const item = loadItem(db, orig.item_id);
          // وحدة السطر الأصلي: إن بيع بالشريط فالكسر يعني أشرطة.
          const q = parseSaleQty(raw.qty);
          if (!q) throw bad(`السطر ${n}: الكمية غير صحيحة`);
          const qtyBase = q.boxes * perBoxOf(item) + q.units * (orig.unit === 'strip' ? Math.max(1, item.pills_per_strip) : 1);
          const { returned } = db.prepare('SELECT COALESCE(SUM(qty_base), 0) AS returned FROM document_lines WHERE source_line_id = ?').get(orig.id);
          const left = orig.qty_base - returned;
          if (qtyBase > left) throw bad(`«${item.name}»: المتاح للإرجاع ${stockText(left, perBoxOf(item))} من أصل ${orig.qty_text}`);
          const share = qtyBase / orig.qty_base;
          const total = Math.round(orig.total_fils * share * paidFactor);
          // يرجع إلى تشغيلته الأصلية، أو إلى تشغيلة مطابقة إن كانت الفاتورة من الأرشيف.
          let lotId = orig.lot_id;
          if (!lotId) {
            const lot = db.prepare('SELECT id FROM lots WHERE item_id = ? AND expiry IS ? AND sale_fils = ?').get(item.id, orig.expiry, orig.price_fils);
            lotId = lot ? lot.id : Number(db.prepare("INSERT INTO lots (item_id, expiry, cost_fils, sale_fils, qty_base, source_type) VALUES (?, ?, ?, ?, 0, 'sale_return')")
              .run(item.id, orig.expiry, Math.round((orig.cost_fils / orig.qty_base) * perBoxOf(item)), orig.price_fils).lastInsertRowid);
          }
          return {
            item_id: item.id, lot_id: lotId, expiry: orig.expiry, qty_base: qtyBase, qty_text: String(raw.qty), unit: orig.unit,
            price_fils: orig.price_fils, unit_price_fils: orig.unit_price_fils, total_fils: total, tax_pct: orig.tax_pct,
            tax_fils: Math.round(orig.tax_fils * share * paidFactor), cost_fils: Math.round(orig.cost_fils * share), source_line_id: orig.id,
          };
        });
      } else {
        const parsed = body.lines.map((raw, i) => {
          const n = i + 1;
          const item = loadItem(db, raw.item_id);
          if (!item) throw bad(`السطر ${n}: المادة غير موجودة`);
          const lot = db.prepare('SELECT * FROM lots WHERE id = ? AND item_id = ?').get(Number(raw.lot_id), item.id);
          if (!lot) throw bad(`السطر ${n}: اختر تشغيلة «${item.name}»`);
          const q = parseSaleQty(raw.qty);
          if (!q) throw bad(`السطر ${n}: الكمية غير صحيحة`);
          const pills = Math.max(1, item.pills_per_strip);
          const unit = q.units ? (raw.unit === 'strip' && item.strips_per_box > 1 ? 'strip' : pills > 1 ? 'pill' : item.strips_per_box > 1 ? 'strip' : null) : null;
          if (q.units && !unit) throw bad(`«${item.name}» لا تُباع بالتجزئة`);
          const unitPrice = unit === 'strip' ? item.strip_fils : unit === 'pill' ? item.pill_fils : null;
          if (q.units && !unitPrice) throw bad(`«${item.name}» بلا سعر وحدة تجزئة`);
          return { item, lot, q, unit, unitPrice, qtyBase: q.boxes * perBoxOf(item) + q.units * (unit === 'strip' ? pills : 1), raw };
        });
        const calc = calcSale({ lines: parsed.map((p) => ({ boxes: p.q.boxes, units: p.q.units, box_fils: p.lot.sale_fils, unit_fils: p.unitPrice, tax_pct: p.item.tax_pct })) });
        lines = parsed.map((p, i) => ({
          item_id: p.item.id, lot_id: p.lot.id, expiry: p.lot.expiry, qty_base: p.qtyBase, qty_text: String(p.raw.qty), unit: p.unit,
          price_fils: p.lot.sale_fils, unit_price_fils: p.unitPrice, total_fils: calc.lines[i].total_fils, tax_pct: p.item.tax_pct,
          tax_fils: calc.lines[i].tax_fils, cost_fils: Math.round((p.lot.cost_fils * p.qtyBase) / perBoxOf(p.item)),
        }));
      }
      const total = lines.reduce((s, l) => s + l.total_fils, 0);
      const tax = lines.reduce((s, l) => s + l.tax_fils, 0);
      for (const l of lines) db.prepare('UPDATE lots SET qty_base = qty_base + ? WHERE id = ?').run(l.qty_base, l.lot_id);
      const docId = insertDocument(db, {
        type: 'sale_return', party_name: partyName ?? source?.party_name, pay_mode: method, source_document_id: source?.id,
        gross_fils: total, net_fils: total - tax, tax_fils: tax, total_fils: total, cost_fils: lines.reduce((s, l) => s + l.cost_fils, 0),
        notes: String(body.notes ?? '').trim() || null, user_name: body.user_name, lines,
      });
      db.prepare('INSERT INTO document_payments (document_id, method, amount_fils) VALUES (?, ?, ?)').run(docId, method, total);
      // نقاط الولاء التي كُسبت على الفاتورة تُسحب بنسبة ما أُرجع منها. حذف المرتجع يعيدها.
      if (source && source.total_fils > 0) {
        const earned = db.prepare('SELECT patient_id, SUM(points) AS p FROM loyalty_moves WHERE document_id = ? AND points > 0 GROUP BY patient_id').get(source.id);
        if (earned?.p > 0) {
          const { taken } = db.prepare(`SELECT COALESCE(-SUM(m.points), 0) AS taken FROM loyalty_moves m JOIN documents d ON d.id = m.document_id
            WHERE d.source_document_id = ? AND d.type = 'sale_return' AND m.points < 0`).get(source.id);
          const back = Math.min(earned.p - taken, Math.round((earned.p * total) / source.total_fils));
          if (back > 0) db.prepare('INSERT INTO loyalty_moves (patient_id, document_id, points, note) VALUES (?, ?, ?, ?)').run(earned.patient_id, docId, -back, `مرتجع من ${source.number}`);
        }
      }
      return docId;
    });
    return loadDocument(db, id);
  });

  // ---------- مرتجع شراء، سند إخراج، سند إتلاف: تُخرج كميات من تشغيلات بالكلفة ----------
  router.post('/api/stock-vouchers', async ({ req }) => {
    const body = await readJson(req);
    const type = ['purchase_return', 'stock_out', 'dispose'].includes(body.type) ? body.type : null;
    if (!type) throw bad('نوع السند غير معروف');
    if (!Array.isArray(body.lines) || !body.lines.length) throw bad('أضف مادة واحدة على الأقل');

    const supplierId = body.supplier_id ? Number(body.supplier_id) : null;
    if (supplierId && !db.prepare('SELECT 1 FROM suppliers WHERE id = ?').get(supplierId)) throw bad('المورد غير موجود', 'supplier_id');
    let reason = null;
    let payMode = 'none';
    if (type === 'purchase_return') {
      if (!supplierId) throw bad('اختر المورد', 'supplier_id');
      payMode = body.pay_mode === 'cash' ? 'cash' : 'credit';
    } else {
      reason = REASONS[type][body.reason] ? body.reason : null;
      if (!reason) throw bad('اختر سبب السند', 'reason');
      if ((reason === 'loan_out' || reason === 'loan_return') && !supplierId) throw bad('اختر الصيدلية', 'supplier_id');
    }

    const id = tx(db, () => {
      const wanted = new Map();
      const lines = body.lines.map((raw, i) => {
        const n = i + 1;
        const item = loadItem(db, raw.item_id);
        if (!item) throw bad(`السطر ${n}: المادة غير موجودة`);
        const lot = db.prepare('SELECT * FROM lots WHERE id = ? AND item_id = ?').get(Number(raw.lot_id), item.id);
        if (!lot) throw bad(`السطر ${n}: اختر تشغيلة «${item.name}»`);
        const qtyBase = toBase(raw.qty, item, n);
        wanted.set(lot.id, (wanted.get(lot.id) || 0) + qtyBase);
        if (wanted.get(lot.id) > lot.qty_base) throw bad(`رصيد «${item.name}» في هذه التشغيلة ${stockText(lot.qty_base, perBoxOf(item))} لا يكفي`);
        const net = Math.round((lot.cost_fils * qtyBase) / perBoxOf(item));
        // مرتجع الشراء ضريبي مثل فاتورته. الإخراج والإتلاف بالكلفة بلا ضريبة.
        const taxPct = type === 'purchase_return' ? item.tax_pct : 0;
        const tax = Math.round((net * taxPct) / 100);
        return {
          item_id: item.id, lot_id: lot.id, expiry: lot.expiry, qty_base: qtyBase, qty_text: stockText(qtyBase, perBoxOf(item)),
          price_fils: lot.cost_fils, net_fils: net, tax_pct: taxPct, tax_fils: tax, total_fils: net + tax, cost_fils: net,
        };
      });
      for (const [lotId, qty] of wanted) db.prepare('UPDATE lots SET qty_base = qty_base - ? WHERE id = ?').run(qty, lotId);
      const net = lines.reduce((s, l) => s + l.net_fils, 0);
      const tax = lines.reduce((s, l) => s + l.tax_fils, 0);
      return insertDocument(db, {
        type, supplier_id: supplierId, party_name: String(body.party_name ?? '').trim() || null, pay_mode: payMode, reason,
        gross_fils: net, net_fils: net, tax_fils: tax, total_fils: net + tax, cost_fils: net,
        notes: String(body.notes ?? '').trim() || null, user_name: body.user_name, lines,
      });
    });
    return loadDocument(db, id);
  });

  // ---------- تعديل تشغيلة: تاريخ الانتهاء وسعر البيع ----------
  router.put('/api/lots/:id', async ({ req, params }) => {
    const id = intParam(params.id);
    const lot = db.prepare('SELECT * FROM lots WHERE id = ?').get(id);
    if (!lot) throw notFound('التشغيلة غير موجودة');
    const body = await readJson(req);
    const expiry = body.expiry || null;
    if (expiry && (!/^\d{4}-\d{2}-\d{2}$/.test(expiry) || Number.isNaN(Date.parse(expiry)))) throw bad('تاريخ الانتهاء غير صحيح', 'expiry');
    const sale = Number(body.sale_fils);
    if (!Number.isInteger(sale) || sale <= 0) throw bad('اكتب سعر البيع', 'sale_fils');
    tx(db, () => {
      // إن وُجدت تشغيلة أخرى بنفس التاريخ والسعر تُدمج الكميتان فيها.
      const twin = db.prepare('SELECT * FROM lots WHERE item_id = ? AND expiry IS ? AND sale_fils = ? AND id != ?').get(lot.item_id, expiry, sale, id);
      if (twin) {
        const qty = twin.qty_base + lot.qty_base;
        const cost = qty > 0 ? Math.round((twin.cost_fils * twin.qty_base + lot.cost_fils * lot.qty_base) / qty) : twin.cost_fils;
        db.prepare('UPDATE lots SET qty_base = ?, cost_fils = ? WHERE id = ?').run(qty, cost, twin.id);
        db.prepare('UPDATE lots SET qty_base = 0 WHERE id = ?').run(id);
      } else {
        db.prepare('UPDATE lots SET expiry = ?, sale_fils = ? WHERE id = ?').run(expiry, sale, id);
      }
      audit(db, { user: body.user_name, entity: 'lots', entityId: id, action: 'update', before: lot, after: { expiry, sale_fils: sale, merged_into: twin?.id ?? null } });
    });
    return { ok: true };
  });

  // ---------- كشف حركة مادة ----------
  router.get('/api/items/:id/movements', ({ params, query }) => {
    const id = intParam(params.id);
    const item = db.prepare('SELECT id, name, code, strips_per_box, pills_per_strip FROM items WHERE id = ?').get(id);
    if (!item) throw notFound('المادة غير موجودة');
    const perBox = perBoxOf(item);
    const limit = Math.min(2000, Math.max(1, Number(query.get('limit')) || 500));
    const isDay = (v) => /^\d{4}-\d{2}-\d{2}$/.test(v || '');
    const from = isDay(query.get('from')) ? query.get('from') : null;
    const to = isDay(query.get('to')) ? query.get('to') : null;
    const user = (query.get('user') || '').trim().toLowerCase();
    const party = (query.get('party') || '').trim().toLowerCase();
    const { stock } = db.prepare('SELECT COALESCE(SUM(qty_base), 0) AS stock FROM lots WHERE item_id = ?').get(id);
    // كل حركات المادة بترتيبها الزمني لحساب الرصيد بعد كل حركة، ثم تُطبَّق الفلاتر.
    const every = db
      .prepare(
        `SELECT d.id AS document_id, d.type, d.number, d.doc_date, d.doc_time, d.legacy, d.party_name, d.user_name, d.notes, d.created_at, s.name AS supplier_name,
                l.qty_base, l.bonus_base, l.expiry, l.price_fils, l.unit_price_fils, l.total_fils
         FROM document_lines l JOIN documents d ON d.id = l.document_id LEFT JOIN suppliers s ON s.id = d.supplier_id
         WHERE l.item_id = ? AND d.status = 'posted' ORDER BY d.doc_date, d.id, l.id`
      )
      .all(id)
      .map((r) => {
        // سند الجرد يحمل الفرق بإشارته: الموجب زيادة والسالب نقص.
        const signed = r.qty_base + r.bonus_base;
        const incoming = r.type === 'stocktake' ? signed >= 0 : IN_TYPES.includes(r.type);
        const qty = Math.abs(signed);
        return { ...r, type_label: TYPE_LABEL[r.type], in_text: incoming ? stockText(qty, perBox) : '', out_text: incoming ? '' : stockText(qty, perBox), signed_base: incoming ? qty : -qty };
      });
    // الرصيد الحالي معروف، فيُحسب رصيد كل حركة رجوعاً منه.
    let running = stock;
    for (let i = every.length - 1; i >= 0; i--) {
      every[i].balance_text = stockText(running, perBox);
      running -= every[i].signed_base;
    }
    const restricted = !seesAllShifts();
    const since = restricted ? shiftSince(db) : null;
    const rows = every.filter((r) =>
      (!from || r.doc_date >= from) && (!to || r.doc_date <= to)
      && (!user || String(r.user_name || '').toLowerCase().includes(user))
      && (!party || String(r.party_name || r.supplier_name || '').toLowerCase().includes(party))
      // من لا يرى كل الورديات: حركات البيع من ورديته فقط.
      && (!restricted || !['sale', 'sale_return'].includes(r.type) || (r.legacy === 0 && r.created_at > since)));
    const inBase = rows.filter((r) => r.signed_base > 0).reduce((s, r) => s + r.signed_base, 0);
    const outBase = rows.filter((r) => r.signed_base < 0).reduce((s, r) => s - r.signed_base, 0);
    const byType = new Map();
    for (const r of rows) byType.set(r.type, (byType.get(r.type) || 0) + Math.abs(r.signed_base));
    const full = db.prepare(`SELECT i.code, i.name, i.sale_fils, s.name AS supplier, sn.name AS scientific, t.rate_pct AS tax_pct
      FROM items i LEFT JOIN suppliers s ON s.id = i.supplier_id LEFT JOIN scientific_names sn ON sn.id = i.scientific_id LEFT JOIN tax_rates t ON t.id = i.tax_id WHERE i.id = ?`).get(id);
    return {
      item: { ...item, ...full }, rows: rows.reverse().slice(0, limit), count: rows.length, restricted,
      in_text: stockText(inBase, perBox), out_text: stockText(outBase, perBox), stock_text: stockText(stock, perBox),
      sold_fils: rows.filter((r) => r.type === 'sale').reduce((s, r) => s + r.total_fils, 0),
      by_type: [...byType].map(([type, qty]) => ({ type, type_label: TYPE_LABEL[type], qty_text: stockText(qty, perBox) })),
    };
  });
}
