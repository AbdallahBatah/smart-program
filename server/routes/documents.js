import { currentUser, currentUserName } from '../context.js';
import { audit, getSetting, setSetting, tx } from '../db.js';
import { bad, notFound, intParam, readJson, HttpError } from '../http.js';
import { calcPurchase, calcSale, parseSaleQty, formatSaleQty } from '../../public/js/docs-calc.js';
import { stockText } from './items.js';
import { checkCreditParty } from './insights.js';
import { seesAllShifts, shiftSince, businessDay, isAdminUser } from '../shift.js';
import { commissionToday } from './commission.js';

export const PREFIX = { purchase: 'PUR', stock_in: 'IN', sale: 'SAL', sale_return: 'RSL', purchase_return: 'RPU', stock_out: 'OUT', dispose: 'DSP', stocktake: 'STK', receipt: 'RCV', payment: 'PAY' };
export const TYPE_LABEL = {
  purchase: 'فاتورة مشتريات', stock_in: 'سند إدخال', sale: 'فاتورة مبيعات',
  sale_return: 'مرتجع بيع', purchase_return: 'مرتجع شراء', stock_out: 'سند إخراج', dispose: 'سند إتلاف', stocktake: 'سند جرد',
};
const PAY_METHODS = ['cash', 'card', 'cliq', 'wallet', 'credit', 'insurance'];

const today = () => new Date().toISOString().slice(0, 10);
const isDate = (v) => typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v) && !Number.isNaN(Date.parse(v));
const perBoxOf = (item) => Math.max(1, item.strips_per_box) * Math.max(1, item.pills_per_strip);

export function nextNumber(db, type) {
  const key = `seq_${type}`;
  const seq = Number(getSetting(db, key, '0')) + 1;
  setSetting(db, key, seq);
  return { seq, number: `${PREFIX[type]}-${String(seq).padStart(6, '0')}` };
}

// الكمية المكتوبة (2.003) إلى أصغر وحدة. في الشراء الكسر يعني أصغر وحدة تجزئة.
function baseQty(text, item, label, lineNo, { allowZero = false } = {}) {
  if (allowZero && (text === undefined || text === null || text === '' || Number(text) === 0)) return 0;
  const q = parseSaleQty(text);
  if (!q) throw bad(`السطر ${lineNo}: ${label} غير صحيحة`);
  const perBox = perBoxOf(item);
  if (q.units >= perBox) throw bad(`السطر ${lineNo}: ${label} ${text} تتجاوز وحدات العلبة (${perBox})`);
  return q.boxes * perBox + q.units;
}

export function loadDocument(db, id) {
  const doc = db
    .prepare(
      `SELECT d.*, s.name AS supplier_name FROM documents d LEFT JOIN suppliers s ON s.id = d.supplier_id WHERE d.id = ?`
    )
    .get(id);
  if (!doc) throw notFound('المستند غير موجود');
  // التنقل بين مستندات النوع نفسه: الأول، السابق، التالي، الأخير.
  const nav = db
    .prepare(
      `SELECT MIN(id) AS first_id, MAX(id) AS last_id,
              MAX(CASE WHEN id < :id THEN id END) AS prev_id, MIN(CASE WHEN id > :id THEN id END) AS next_id,
              COUNT(*) AS count, SUM(CASE WHEN id <= :id THEN 1 ELSE 0 END) AS position
       FROM documents WHERE type = :type AND status = 'posted'`
    )
    .get({ id, type: doc.type });
  return {
    ...doc,
    nav,
    type_label: TYPE_LABEL[doc.type],
    lines: db
      .prepare(
        `SELECT l.*, i.name AS item_name, i.code AS item_code,
                (SELECT COALESCE(SUM(r.qty_base), 0) FROM document_lines r WHERE r.source_line_id = l.id) AS returned_base
         FROM document_lines l JOIN items i ON i.id = l.item_id WHERE l.document_id = ? ORDER BY l.line_no`
      )
      .all(id),
    payments: db.prepare('SELECT method, amount_fils FROM document_payments WHERE document_id = ? ORDER BY id').all(id),
  };
}

// يعكس أثر المستند على المخزون تمهيداً لحذفه أو تعديله. يرفض إن لم يعد العكس ممكناً.
export function reverseDocument(db, doc) {
  if (doc.legacy) throw bad('مستندات الأرشيف منقولة من البرنامج القديم للعرض فقط، ولا تُعدَّل ولا تُحذف.');
  if (doc.status !== 'posted') throw bad('المستند محذوف مسبقاً.');
  if (['SUBMITTED', 'ALREADY_SUBMITTED'].includes(doc.einv_status)) throw bad('الفاتورة معتمدة في نظام الفوترة الوطني، فلا تُعدَّل ولا تُحذف. صحّحها بمرتجع بيع مرتبط بها.');
  if (doc.claim_id) throw bad('الفاتورة داخلة في مطالبة تأمين، فلا تُعدَّل ولا تُحذف. ألغِ المطالبة أولاً.');
  const lines = db.prepare('SELECT l.*, i.name AS item_name FROM document_lines l JOIN items i ON i.id = l.item_id WHERE l.document_id = ?').all(doc.id);
  // نقاط الولاء المكتسبة أو المستبدلة بهذه الفاتورة تُلغى معها.
  db.prepare('DELETE FROM loyalty_moves WHERE document_id = ?').run(doc.id);
  if (doc.type === 'sale') {
    const ret = db.prepare("SELECT number FROM documents WHERE source_document_id = ? AND status = 'posted'").get(doc.id);
    if (ret) throw bad(`للفاتورة مرتجع (${ret.number}). احذف المرتجع أولاً.`);
  }
  // الداخل إلى المخزون يُسحب منه عند العكس، والخارج يُعاد إليه.
  const wasIncoming = ['purchase', 'stock_in', 'sale_return'].includes(doc.type);
  const perLot = new Map();
  for (const l of lines) {
    if (!l.lot_id) continue;
    const entry = perLot.get(l.lot_id) || { qty: 0, name: l.item_name };
    entry.qty += l.qty_base + l.bonus_base;
    perLot.set(l.lot_id, entry);
  }
  for (const [lotId, { qty, name }] of perLot) {
    if (wasIncoming) {
      const lot = db.prepare('SELECT qty_base FROM lots WHERE id = ?').get(lotId);
      if (!lot || lot.qty_base < qty) {
        throw bad(doc.type === 'sale_return'
          ? `الكمية المرتجعة من «${name}» بيعت مجدداً، فلا يمكن حذف المرتجع.`
          : `بيع أو أُخرج من «${name}» بعد إدخالها بهذا السند، فلا يمكن حذفه أو تعديله.`);
      }
      db.prepare('UPDATE lots SET qty_base = qty_base - ? WHERE id = ?').run(qty, lotId);
    } else {
      db.prepare('UPDATE lots SET qty_base = qty_base + ? WHERE id = ?').run(qty, lotId);
    }
  }
}

// عند تعديل مستند: يُعكس القديم ويُلغى، ويأخذ الجديد رقمه وتسلسله.
function retire(db, old, user) {
  reverseDocument(db, old);
  db.prepare("UPDATE documents SET status = 'void', number = number || '~' || id WHERE id = ?").run(old.id);
  audit(db, { user, entity: 'documents', entityId: old.id, action: 'replace', before: { number: old.number, total_fils: old.total_fils } });
  return { seq: old.seq, number: old.number };
}

function replaceTarget(db, body, types) {
  if (!body.replace_id) return null;
  const old = db.prepare('SELECT * FROM documents WHERE id = ?').get(Number(body.replace_id));
  if (!old || !types.includes(old.type)) throw notFound('المستند المطلوب تعديله غير موجود');
  return old;
}

export function registerDocuments(router, db) {
  // ---------- المشتريات وسندات الإدخال ----------
  router.post('/api/purchases', async ({ req }) => {
    const body = await readJson(req);
    const replace = replaceTarget(db, body, ['purchase', 'stock_in']);
    const type = replace ? replace.type : body.type === 'stock_in' ? 'stock_in' : 'purchase';

    const supplierId = body.supplier_id ? Number(body.supplier_id) : null;
    if (supplierId && !db.prepare('SELECT 1 FROM suppliers WHERE id = ?').get(supplierId)) throw bad('المورد غير موجود', 'supplier_id');
    if (type === 'purchase' && !supplierId) throw bad('اختر المورد', 'supplier_id');

    const docDate = body.doc_date || today();
    if (!isDate(docDate)) throw bad('تاريخ الفاتورة غير صحيح', 'doc_date');
    const refNo = String(body.ref_no ?? '').trim() || null;
    if (type === 'purchase' && !refNo) throw bad('اكتب رقم فاتورة المورد', 'ref_no');

    const stockInKind = type === 'stock_in' ? (body.stock_in_kind === 'loan' ? 'loan' : 'purchase') : null;
    let payMode = body.pay_mode === 'credit' ? 'credit' : 'cash';
    if (stockInKind === 'loan') payMode = 'loan';
    if (payMode === 'credit' && !supplierId) throw bad('الشراء بالذمم يحتاج مورداً', 'supplier_id');
    if (stockInKind === 'loan' && !supplierId) throw bad('اختر الصيدلية أو الجهة المُعيرة', 'supplier_id');
    let dueDate = null;
    if (payMode === 'credit' && Number(body.due_days) > 0) {
      const d = new Date(`${docDate}T00:00:00Z`);
      d.setUTCDate(d.getUTCDate() + Math.trunc(Number(body.due_days)));
      dueDate = d.toISOString().slice(0, 10);
    }

    if (!Array.isArray(body.lines) || !body.lines.length) throw bad('أضف مادة واحدة على الأقل');
    const lines = body.lines.map((raw, index) => {
      const n = index + 1;
      const item = db
        .prepare('SELECT i.*, t.rate_pct AS tax_pct FROM items i JOIN tax_rates t ON t.id = i.tax_id WHERE i.id = ?')
        .get(Number(raw.item_id));
      if (!item) throw bad(`السطر ${n}: المادة غير موجودة`);
      const perBox = perBoxOf(item);
      const qtyBase = baseQty(raw.qty, item, 'الكمية', n);
      const bonusBase = baseQty(raw.bonus, item, 'البونص', n, { allowZero: true });
      const cost = Number(raw.cost_fils);
      if (!Number.isInteger(cost) || cost < 0) throw bad(`السطر ${n}: سعر الشراء غير صحيح`);
      const sale = Number(raw.sale_fils);
      if (!Number.isInteger(sale) || sale <= 0) throw bad(`السطر ${n}: اكتب سعر البيع`);
      const expiry = raw.expiry || null;
      if (expiry && !isDate(expiry)) throw bad(`السطر ${n}: تاريخ الانتهاء غير صحيح`);
      if (item.has_expiry && !expiry) throw bad(`السطر ${n}: اكتب تاريخ انتهاء «${item.name}»`);
      const pct = Number(raw.discount_pct) || 0;
      if (pct < 0 || pct > 1000) throw bad(`السطر ${n}: نسبة الخصم غير صحيحة`);
      // ضريبة السطر تُختار في فاتورة المشتريات وسند الإدخال، وإن اختلفت عن بطاقة المادة تُحدَّث البطاقة بها (آخر فاتورة هي المرجع).
      let taxPct = item.tax_pct;
      let newTaxId = null;
      if (raw.tax_id !== undefined && raw.tax_id !== null && Number(raw.tax_id) !== item.tax_id) {
        const rate = db.prepare('SELECT id, rate_pct FROM tax_rates WHERE id = ?').get(Number(raw.tax_id));
        if (!rate) throw bad(`السطر ${n}: فئة الضريبة غير معروفة`);
        taxPct = rate.rate_pct;
        newTaxId = rate.id;
      }
      return {
        item, perBox, qtyBase, bonusBase, cost, sale, expiry, newTaxId,
        discount_pct: pct,
        discount_kind: raw.discount_kind === 'plain' ? 'plain' : 'bonus',
        // سند الإدخال يُعامل كفاتورة المشتريات: تُحسب عليه ضريبة المادة أو ما يُختار في السطر.
        tax_pct: taxPct,
      };
    });

    const discount = body.discount && Number(body.discount.value) > 0
      ? {
          type: body.discount.type === 'amount' ? 'amount' : 'pct',
          value: Number(body.discount.value),
          kind: body.discount.kind === 'plain' ? 'plain' : 'bonus',
        }
      : null;
    const calc = calcPurchase({
      lines: lines.map((l) => ({
        qty: l.qtyBase / l.perBox, bonus: l.bonusBase / l.perBox, cost_fils: l.cost,
        discount_pct: l.discount_pct, discount_kind: l.discount_kind, tax_pct: l.tax_pct,
      })),
      discount,
    });

    const id = tx(db, () => {
      const reused = replace ? retire(db, replace, body.user_name) : null;
      // رقم فاتورة المورد لا يتكرر لنفس المورد.
      if (type === 'purchase') {
        const dup = db
          .prepare("SELECT number FROM documents WHERE type = 'purchase' AND supplier_id = ? AND ref_no = ? AND status = 'posted' AND legacy = 0")
          .get(supplierId, refNo);
        if (dup) throw bad(`رقم الفاتورة ${refNo} مسجّل لهذا المورد في السند ${dup.number}`, 'ref_no');
      }
      const { seq, number } = reused ?? nextNumber(db, type);
      const { lastInsertRowid } = db
        .prepare(
          `INSERT INTO documents (type, number, seq, doc_date, supplier_id, ref_no, pay_mode, due_date, stock_in_kind,
             gross_fils, line_discount_fils, invoice_discount_fils, net_fils, tax_fils, total_fils, discount_json, notes, user_name)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
        )
        .run(
          type, number, seq, docDate, supplierId, refNo, payMode, dueDate, stockInKind,
          calc.gross_fils, calc.line_discount_fils, calc.invoice_discount_fils, calc.net_fils, calc.tax_fils, calc.total_fils,
          discount ? JSON.stringify(discount) : null, String(body.notes ?? '').trim() || null, body.user_name || null
        );
      const docId = Number(lastInsertRowid);

      const findLot = db.prepare('SELECT * FROM lots WHERE item_id = ? AND expiry IS ? AND sale_fils = ?');
      const insertLine = db.prepare(
        `INSERT INTO document_lines (document_id, line_no, item_id, lot_id, expiry, qty_base, bonus_base, qty_text, price_fils, sale_fils,
           discount_pct, discount_kind, gross_fils, net_fils, tax_pct, tax_fils, total_fils, cost_fils)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      );
      lines.forEach((l, i) => {
        const c = calc.lines[i];
        const added = l.qtyBase + l.bonusBase;
        // التشغيلة = المادة + تاريخ الانتهاء + سعر البيع. الإضافة إلى تشغيلة موجودة تعدّل كلفتها بالمتوسط.
        let lot = findLot.get(l.item.id, l.expiry, l.sale);
        if (lot) {
          const cost = lot.qty_base > 0
            ? Math.round((lot.cost_fils * lot.qty_base + c.unit_cost_fils * added) / (lot.qty_base + added))
            : c.unit_cost_fils;
          db.prepare('UPDATE lots SET qty_base = qty_base + ?, cost_fils = ? WHERE id = ?').run(added, cost, lot.id);
        } else {
          const res = db
            .prepare('INSERT INTO lots (item_id, expiry, cost_fils, sale_fils, qty_base, source_type, source_id) VALUES (?, ?, ?, ?, ?, ?, ?)')
            .run(l.item.id, l.expiry, c.unit_cost_fils, l.sale, added, type, docId);
          lot = { id: Number(res.lastInsertRowid) };
        }
        insertLine.run(
          docId, i + 1, l.item.id, lot.id, l.expiry, l.qtyBase, l.bonusBase, stockText(l.qtyBase, l.perBox), l.cost, l.sale,
          l.discount_pct, l.discount_kind, c.gross_fils, c.net_fils, l.tax_pct, c.tax_fils, c.total_fils, c.unit_cost_fils
        );
        // بطاقة المادة تحمل آخر سعر شراء وآخر سعر بيع، والرصيد القديم يبقى على سعر تشغيلته.
        db.prepare("UPDATE items SET cost_fils = ?, sale_fils = ?, updated_at = datetime('now') WHERE id = ?").run(l.cost, l.sale, l.item.id);
        if (l.newTaxId) {
          db.prepare("UPDATE items SET tax_id = ?, updated_at = datetime('now') WHERE id = ?").run(l.newTaxId, l.item.id);
          audit(db, { user: body.user_name, entity: 'items', entityId: l.item.id, action: 'tax', before: { tax_pct: l.item.tax_pct }, after: { tax_pct: l.tax_pct, document: number } });
        }
        if (supplierId && !l.item.supplier_id) db.prepare('UPDATE items SET supplier_id = ? WHERE id = ?').run(supplierId, l.item.id);
      });
      audit(db, { user: body.user_name, entity: 'documents', entityId: docId, action: reused ? 'update' : 'create', after: { type, number, total_fils: calc.total_fils, lines: lines.length } });
      return docId;
    });
    return loadDocument(db, id);
  });

  // ---------- المبيعات ----------
  router.post('/api/sales', async ({ req }) => {
    const body = await readJson(req);
    if (!Array.isArray(body.lines) || !body.lines.length) throw bad('الفاتورة فارغة. أضف مادة أولاً.');
    // فاتورة بيعت بلا اتصال وتُرحَّل الآن: إن وصلت من قبل تُعاد كما هي ولا تتكرر، وتحمل تاريخ بيعها الفعلي.
    const offlineId = /^[A-Za-z0-9-]{8,64}$/.test(String(body.offline_id || '')) ? String(body.offline_id) : null;
    if (offlineId) {
      const done = db.prepare('SELECT id FROM documents WHERE offline_id = ?').get(offlineId);
      if (done) return loadDocument(db, done.id);
    }
    const soldOn = offlineId && /^\d{4}-\d{2}-\d{2}$/.test(String(body.offline_at || '').slice(0, 10)) ? String(body.offline_at).slice(0, 10) : null;
    const now = soldOn && soldOn <= today() && soldOn >= new Date(Date.now() - 30 * 86400000).toISOString().slice(0, 10) ? soldOn : today();
    const replace = replaceTarget(db, body, ['sale']);
    const user = currentUser();
    // تعديل فاتورة بيع: ضمن عدد الأيام المسموح للمستخدم.
    if (replace && user && user.role !== 'admin') {
      const age = Math.floor((Date.parse(now) - Date.parse(replace.doc_date)) / 86400000);
      if (age > user.edit_days) throw bad(user.edit_days ? `تعديل الفواتير مسموح لك خلال ${user.edit_days} يوم من تاريخها. هذه الفاتورة عمرها ${age} يوماً. راجع المدير.` : 'تعديل الفواتير مسموح لك في يومها فقط. راجع المدير.');
    }

    const priceEdits = [];
    const lines = body.lines.map((raw, index) => {
      const n = index + 1;
      const item = db
        .prepare('SELECT i.*, t.rate_pct AS tax_pct FROM items i JOIN tax_rates t ON t.id = i.tax_id WHERE i.id = ?')
        .get(Number(raw.item_id));
      if (!item) throw bad(`السطر ${n}: المادة غير موجودة`);
      if (!item.is_active) throw bad(`«${item.name}» مادة موقوفة`);
      const lot = db.prepare('SELECT * FROM lots WHERE id = ? AND item_id = ?').get(Number(raw.lot_id), item.id);
      if (!lot) throw bad(`السطر ${n}: اختر تشغيلة «${item.name}»`);
      if (lot.expiry && lot.expiry < now) throw bad(`«${item.name}» منتهية الصلاحية (${lot.expiry}) ولا تُباع`);

      const q = parseSaleQty(raw.qty);
      if (!q) throw bad(`السطر ${n}: الكمية غير صحيحة`);
      const strips = Math.max(1, item.strips_per_box);
      const pills = Math.max(1, item.pills_per_strip);
      let unit = null;
      let unitPrice = null;
      let unitBase = 0;
      if (q.units > 0) {
        // وحدة التجزئة: شريط أو حبة. إن كان للمادة مستوى واحد فهو المقصود.
        if (strips > 1 && pills > 1) unit = raw.unit === 'strip' ? 'strip' : 'pill';
        else if (pills > 1) unit = 'pill';
        else if (strips > 1) unit = 'strip';
        else throw bad(`«${item.name}» لا تُباع بالتجزئة. عرّف وحداتها في بطاقة المادة.`);
        unitPrice = unit === 'strip' ? item.strip_fils : item.pill_fils;
        unitBase = unit === 'strip' ? pills : 1;
        const limit = unit === 'strip' ? strips : strips * pills;
        if (q.units >= limit) throw bad(`السطر ${n}: ${q.units} ${unit === 'strip' ? 'شريط' : 'حبة'} تساوي علبة أو أكثر. اكتبها علباً.`);
        if (!unitPrice) throw bad(`«${item.name}» بلا سعر ${unit === 'strip' ? 'شريط' : 'حبة'}. حدده في بطاقة المادة.`);
      }
      const offer = item.offer_fils && item.offer_from <= now && item.offer_to >= now ? item.offer_fils : null;
      const pct = Number(raw.discount_pct) || 0;
      if (pct < 0 || pct > 100) throw bad(`السطر ${n}: نسبة الخصم غير صحيحة`);
      if (pct > 0 && !item.is_discountable) throw bad(`«${item.name}» غير خاضعة للخصم`);
      // سعر معدَّل من شاشة البيع (أقل أو أكثر): يحتاج صلاحية «تعديل سعر البيع»، وسعر التجزئة يتبعه بالنسبة.
      let boxPrice = offer ?? lot.sale_fils;
      if (raw.price_fils !== undefined && raw.price_fils !== null && Number(raw.price_fils) !== boxPrice) {
        const custom = Number(raw.price_fils);
        if (!Number.isInteger(custom) || custom <= 0) throw bad(`السطر ${n}: السعر غير صحيح`);
        const u = currentUser();
        if (u && u.role !== 'admin' && !u.permissions.includes('price_edit')) throw new HttpError(403, 'لا تملك صلاحية تعديل سعر البيع. راجع المدير.');
        if (unitPrice && boxPrice > 0) unitPrice = Math.round((unitPrice * custom) / boxPrice);
        boxPrice = custom;
        priceEdits.push({ item: item.name, from: offer ?? lot.sale_fils, to: custom });
      }
      return {
        item, lot, q, unit, perBox: strips * pills,
        qtyBase: q.boxes * strips * pills + q.units * unitBase,
        box_fils: boxPrice,
        unit_fils: unitPrice,
        discount_pct: pct,
        tax_pct: item.tax_pct,
      };
    });

    // بيع على حساب شركة تأمين (كما في Smart): خصم الشركة على الفاتورة، المريض يدفع نسبة تحمّله بطريقته،
    // والباقي ذمم على الشركة. الخادم هو من يحسب الخصم والدفعات حتى لا تختلف عن الإعداد.
    const insSale = body.insurance_sale && typeof body.insurance_sale === 'object' ? body.insurance_sale : null;
    let insSaleCompany = null;
    if (insSale) {
      insSaleCompany = db.prepare('SELECT * FROM insurance_companies WHERE id = ? AND is_active = 1').get(Number(insSale.company_id) || 0);
      if (!insSaleCompany) throw bad('اختر شركة التأمين', 'insurance');
      if (!['cash', 'card', 'cliq', 'wallet'].includes(insSale.share_method || 'cash')) throw bad('طريقة دفع تحمّل المريض غير معروفة', 'insurance');
      const share = Number(insSale.share_pct);
      // التحمّل نسبة، أو مبلغ فعلي أخذه الصيدلاني من المريض.
      if (insSale.share_amount_fils !== undefined && insSale.share_amount_fils !== null) {
        const amt = Number(insSale.share_amount_fils);
        if (!Number.isInteger(amt) || amt < 0) throw bad('مبلغ تحمّل المريض غير صحيح', 'insurance');
      } else if (!Number.isFinite(share) || share < 0 || share > 100) throw bad('نسبة تحمّل المريض بين 0 و100', 'insurance');
    }
    const insDiscountPct = insSale ? Math.min(100, Math.max(0, Number(getSetting(db, 'insurance_discount_pct', '6')) || 0)) : 0;
    const discount = insSale ? (insDiscountPct > 0 ? { type: 'pct', value: insDiscountPct } : null) : body.discount && body.discount.value !== '' && body.discount.value !== null && body.discount.value !== undefined
      ? { type: ['pct', 'amount', 'final'].includes(body.discount.type) ? body.discount.type : 'pct', value: Number(body.discount.value) }
      : null;
    if (discount && (!Number.isFinite(discount.value) || (discount.type === 'final' && discount.value < 0) || (discount.type === 'pct' && discount.value < -100))) throw bad('قيمة الخصم غير صحيحة', 'discount');
    const calc = calcSale({
      lines: lines.map((l) => ({ boxes: l.q.boxes, units: l.q.units, box_fils: l.box_fils, unit_fils: l.unit_fils, discount_pct: l.discount_pct, tax_pct: l.tax_pct })),
      discount,
    });
    // حد الخصم للمستخدم: مجموع خصم السطور والفاتورة نسبةً إلى المجموع قبل الخصم.
    if (user && user.role !== 'admin' && calc.gross_fils > 0 && !insSale) {
      const given = ((calc.gross_fils - calc.total_fils) / calc.gross_fils) * 100;
      if (given > user.max_discount_pct + 0.005) throw bad(`الخصم ${given.toFixed(1)}% يتجاوز الحد المسموح لك (${user.max_discount_pct}%). راجع المدير.`, 'discount');
    }
    // خصم سالب (زيادة على الفاتورة: أخذ البائع أكثر من السعر) يحتاج صلاحية تعديل السعر.
    if (calc.invoice_discount_fils < 0 && user && user.role !== 'admin' && !user.permissions.includes('price_edit')) {
      throw new HttpError(403, 'لا تملك صلاحية زيادة مبلغ الفاتورة. راجع المدير.');
    }

    const partyName = insSale ? insSaleCompany.name : String(body.party_name ?? '').trim() || null;
    // تحمّل المريض نسبة من قيمة الفاتورة قبل خصم الشركة، والشركة عليها الباقي بعد خصمها.
    const insBefore = calc.total_fils + calc.invoice_discount_fils;
    const insByAmount = insSale && insSale.share_amount_fils !== undefined && insSale.share_amount_fils !== null;
    const insPatient = !insSale ? 0 : Math.min(calc.total_fils, insByAmount ? Number(insSale.share_amount_fils) : Math.round((insBefore * Number(insSale.share_pct)) / 100));
    let payments = insSale
      ? [{ method: insSale.share_method || 'cash', amount_fils: insPatient }, { method: 'credit', amount_fils: calc.total_fils - insPatient }]
      : Array.isArray(body.payments) && body.payments.length
        ? body.payments.map((p) => ({ method: p.method, amount_fils: Math.round(Number(p.amount_fils)) }))
        : [{ method: 'cash', amount_fils: calc.total_fils }];
    payments = payments.filter((p) => p.amount_fils > 0 || calc.total_fils === 0);
    for (const p of payments) {
      if (!PAY_METHODS.includes(p.method)) throw bad('طريقة الدفع غير معروفة', 'payments');
      if (!Number.isInteger(p.amount_fils) || p.amount_fils < 0) throw bad('مبلغ الدفع غير صحيح', 'payments');
    }
    // التأمين: حصة الشركة تُدفع بطريقة insurance وتدخل في مطالبتها. المريض والموافقة اختياريان.
    const insuranceFils = payments.filter((p) => p.method === 'insurance').reduce((s, p) => s + p.amount_fils, 0);
    const ins = body.insurance || {};
    const patientId = Number(ins.patient_id) || null;
    const insCompany = Number(ins.company_id) || null;
    const insClass = Number(ins.class_id) || null;
    if (insuranceFils > 0 && !db.prepare('SELECT 1 FROM insurance_companies WHERE id = ?').get(insCompany)) throw bad('اختر شركة التأمين', 'insurance');
    if (insClass && !db.prepare('SELECT 1 FROM insurance_classes WHERE id = ? AND company_id = ?').get(insClass, insCompany)) throw bad('فئة التأمين لا تتبع الشركة', 'insurance');
    if (patientId && !db.prepare('SELECT 1 FROM patients WHERE id = ?').get(patientId)) throw bad('المريض غير موجود', 'insurance');
    // نقاط الولاء: الاستبدال يظهر خصماً على الفاتورة، فيجب أن يغطيه الخصم المرسل.
    const loyalty = { on: getSetting(db, 'loyalty_enabled', '0') === '1', rate: Number(getSetting(db, 'loyalty_rate', '1')) || 0, value: Number(getSetting(db, 'loyalty_value_fils', '10')) || 0 };
    const redeem = Math.max(0, Math.round(Number(body.redeem_points) || 0));
    if (redeem) {
      if (!loyalty.on || !patientId) throw bad('استبدال النقاط يحتاج مريضاً معرَّفاً ونقاط ولاء مفعّلة', 'redeem');
      const balance = db.prepare('SELECT COALESCE(SUM(points), 0) AS p FROM loyalty_moves WHERE patient_id = ? AND (document_id IS NULL OR document_id <> ?)').get(patientId, replace?.id ?? 0).p;
      if (redeem > balance) throw bad(`رصيد نقاط المريض ${balance} لا يكفي لاستبدال ${redeem}`, 'redeem');
      if (calc.gross_fils - calc.total_fils < redeem * loyalty.value) throw bad('خصم الفاتورة أقل من قيمة النقاط المستبدلة', 'redeem');
    }
    const paid = payments.reduce((s, p) => s + p.amount_fils, 0);
    if (paid !== calc.total_fils) throw bad(`مجموع الدفعات ${(paid / 1000).toFixed(3)} لا يساوي قيمة الفاتورة ${(calc.total_fils / 1000).toFixed(3)}`, 'payments');
    if (payments.some((p) => p.method === 'credit') && !partyName) throw bad('البيع بالذمم يحتاج اسم الحساب', 'party_name');
    if (payments.some((p) => p.method === 'credit')) checkCreditParty(db, partyName, body.account_password);

    const id = tx(db, () => {
      // عند التعديل يُعاد رصيد الفاتورة القديمة أولاً، ثم يُتحقق من الرصيد للكميات الجديدة.
      const reused = replace ? retire(db, replace, body.user_name) : null;
      // التحقق من الرصيد داخل المعاملة: مجموع الكمية المطلوبة من كل تشغيلة.
      const wanted = new Map();
      for (const l of lines) wanted.set(l.lot.id, (wanted.get(l.lot.id) || 0) + l.qtyBase);
      for (const [lotId, qty] of wanted) {
        const lot = db.prepare('SELECT l.qty_base, i.name FROM lots l JOIN items i ON i.id = l.item_id WHERE l.id = ?').get(lotId);
        if (lot.qty_base < qty) {
          const line = lines.find((l) => l.lot.id === lotId);
          throw bad(`رصيد «${lot.name}» في هذه التشغيلة ${stockText(lot.qty_base, line.perBox)} لا يكفي`);
        }
      }
      const { seq, number } = reused ?? nextNumber(db, 'sale');
      const costs = lines.map((l) => Math.round((l.lot.cost_fils * l.qtyBase) / l.perBox));
      const { lastInsertRowid } = db
        .prepare(
          `INSERT INTO documents (type, number, seq, doc_date, party_name, pay_mode, gross_fils, line_discount_fils, invoice_discount_fils,
             net_fils, tax_fils, total_fils, cost_fils, discount_json, notes, user_name)
           VALUES ('sale', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
        )
        .run(
          number, seq, replace ? replace.doc_date : now, partyName, payments.length > 1 ? 'split' : payments[0]?.method ?? 'cash',
          calc.gross_fils, calc.line_discount_fils, calc.invoice_discount_fils, calc.total_fils - calc.tax_fils, calc.tax_fils, calc.total_fils,
          costs.reduce((s, c) => s + c, 0), discount ? JSON.stringify(discount) : null, String(body.notes ?? '').trim() || null, body.user_name || null
        );
      const docId = Number(lastInsertRowid);
      const insertLine = db.prepare(
        `INSERT INTO document_lines (document_id, line_no, item_id, lot_id, expiry, qty_base, qty_text, unit, price_fils, unit_price_fils,
           discount_pct, gross_fils, net_fils, tax_pct, tax_fils, total_fils, cost_fils)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      );
      lines.forEach((l, i) => {
        const c = calc.lines[i];
        insertLine.run(
          docId, i + 1, l.item.id, l.lot.id, l.lot.expiry, l.qtyBase, formatSaleQty(l.q), l.unit, l.box_fils, l.unit_fils,
          l.discount_pct, c.gross_fils, c.net_fils, l.tax_pct, c.tax_fils, c.total_fils, costs[i]
        );
        db.prepare('UPDATE lots SET qty_base = qty_base - ? WHERE id = ?').run(l.qtyBase, l.lot.id);
      });
      const insertPayment = db.prepare('INSERT INTO document_payments (document_id, method, amount_fils) VALUES (?, ?, ?)');
      for (const p of payments) insertPayment.run(docId, p.method, p.amount_fils);
      if (insSale) {
        const patient = String(insSale.patient_name ?? '').trim().slice(0, 120);
        const note = [`تأمين: ${insSaleCompany.name}`, patient ? `المريض: ${patient}` : '', insByAmount ? `تحمّل المريض مبلغ ${(insPatient / 1000).toFixed(3)}` : `تحمّل المريض ${Number(insSale.share_pct)}% = ${(insPatient / 1000).toFixed(3)}`, `خصم الشركة ${insDiscountPct}%`,
          String(insSale.approval_no ?? '').trim() ? `موافقة ${String(insSale.approval_no).trim()}` : ''].filter(Boolean).join(' · ');
        db.prepare('UPDATE documents SET insurance_company_id = ?, approval_no = ?, notes = ? WHERE id = ?').run(insSaleCompany.id, String(insSale.approval_no ?? '').trim() || null, note, docId);
      }
      if (patientId || insuranceFils > 0) {
        db.prepare('UPDATE documents SET patient_id = ?, insurance_company_id = ?, insurance_class_id = ?, approval_no = ?, insurance_fils = ? WHERE id = ?')
          .run(patientId, insuranceFils > 0 ? insCompany : null, insuranceFils > 0 ? insClass : null, String(ins.approval_no ?? '').trim() || null, insuranceFils, docId);
      }
      if (offlineId) db.prepare('UPDATE documents SET offline_id = ? WHERE id = ?').run(offlineId, docId);
      if (loyalty.on && patientId) {
        const move = db.prepare('INSERT INTO loyalty_moves (patient_id, document_id, points, note) VALUES (?, ?, ?, ?)');
        if (redeem) move.run(patientId, docId, -redeem, 'استبدال');
        // الكسب: نقاط لكل دينار مدفوع، ونقاط المادة المعرَّفة لكل علبة.
        const earned = Math.floor((calc.total_fils / 1000) * loyalty.rate) + Math.floor(lines.reduce((s, l) => s + (Number(l.item.points) || 0) * (l.qtyBase / perBoxOf(l.item)), 0));
        if (earned > 0) move.run(patientId, docId, earned, 'كسب');
      }
      audit(db, { user: body.user_name, entity: 'documents', entityId: docId, action: reused ? 'update' : 'create', after: { type: 'sale', number, total_fils: calc.total_fils, lines: lines.length, ...(priceEdits.length ? { price_edits: priceEdits } : {}) } });
      return docId;
    });
    const doc = loadDocument(db, id);
    doc.controlled_items = lines.filter((l) => l.item.is_controlled).map((l) => l.item.name);
    return doc;
  });

  // ---------- العرض ----------
  router.get('/api/documents', ({ query }) => {
    const where = ["d.status = 'posted'"];
    const args = {};
    const types = (query.get('type') || '').split(',').filter((t) => PREFIX[t]);
    if (types.length) where.push(`d.type IN (${types.map((t) => `'${t}'`).join(',')})`);
    const q = (query.get('q') || '').trim();
    if (q) {
      where.push('(d.number LIKE :q OR d.ref_no LIKE :q OR s.name LIKE :q OR d.party_name LIKE :q)');
      args.q = `%${q}%`;
    }
    for (const [param, op] of [['from', '>='], ['to', '<=']]) {
      if (isDate(query.get(param))) {
        where.push(`d.doc_date ${op} :${param}`);
        args[param] = query.get(param);
      }
    }
    for (const [param, col] of [['user', 'd.user_name'], ['party', 'd.party_name']]) {
      const v = (query.get(param) || '').trim();
      if (v) { where.push(`${col} LIKE :${param}`); args[param] = `%${v}%`; }
    }
    if (PAY_METHODS.includes(query.get('pay')) || query.get('pay') === 'split') { where.push('d.pay_mode = :pay'); args.pay = query.get('pay'); }
    const restricted = !seesAllShifts();
    if (restricted) {
      // غير المدير: فواتير مبيعاته هو في يوم العمل الحالي فقط (أو فاتورة يبحث عنها برقمها).
      where.push("(d.type NOT IN ('sale', 'sale_return') OR (d.created_at >= :since AND d.legacy = 0 AND d.user_name = :me) OR d.number = :exact)");
      args.since = shiftSince(db);
      args.me = currentUserName() || '';
      args.exact = q;
    }
    const limit = Math.min(200, Math.max(1, Number(query.get('limit')) || 50));
    const offset = Math.max(0, Number(query.get('offset')) || 0);
    const from = `FROM documents d LEFT JOIN suppliers s ON s.id = d.supplier_id WHERE ${where.join(' AND ')}`;
    const totals = db.prepare(`SELECT COUNT(*) AS total, COALESCE(SUM(d.total_fils), 0) AS total_fils ${from}`).get(args);
    // المجموع لكل نوع مستند ضمن الفلتر نفسه (لا يُخلط البيع بالمرتجع والمشتريات).
    const byType = db.prepare(`SELECT d.type AS type, COUNT(*) AS count, COALESCE(SUM(d.total_fils), 0) AS total_fils ${from} GROUP BY d.type ORDER BY d.type`).all(args);
    const rows = db
      .prepare(
        `SELECT d.id, d.type, d.number, d.doc_date, d.created_at, d.ref_no, d.pay_mode, d.party_name, d.total_fils, d.tax_fils, d.cost_fils,
                d.invoice_discount_fils, d.stock_in_kind, d.user_name, d.legacy, d.doc_time, s.name AS supplier_name,
                (SELECT COUNT(*) FROM document_lines l WHERE l.document_id = d.id) AS line_count
         ${from} ORDER BY d.id DESC LIMIT ${limit} OFFSET ${offset}`
      )
      .all(args)
      .map((r) => ({ ...r, type_label: TYPE_LABEL[r.type] }));
    return { ...totals, limit, offset, rows, restricted, by_type: byType.map((t) => ({ ...t, type_label: TYPE_LABEL[t.type] || t.type })) };
  });

  // ملخص مبيعات اليوم لشاشة البيع: كل مستخدم يرى مبيعاته هو في يوم العمل (من 7 صباحاً)، والمدير يرى المجموع وتفصيل كل مستخدم.
  router.get('/api/sales/today', () => {
    const day = businessDay(db);
    const admin = isAdminUser();
    const me = currentUserName() || '';
    const who = admin ? '' : ' AND d.user_name = ?';
    const args = admin ? [day.from, day.to] : [day.from, day.to, me];
    const base = `FROM documents d WHERE d.type = 'sale' AND d.status = 'posted' AND d.legacy = 0 AND d.created_at >= ? AND d.created_at < ?${who}`;
    const head = db.prepare(`SELECT COUNT(*) AS count, COALESCE(SUM(d.total_fils), 0) AS total_fils ${base}`).get(...args);
    const pay = `FROM document_payments p JOIN documents d ON d.id = p.document_id WHERE d.type = 'sale' AND d.status = 'posted' AND d.legacy = 0 AND d.created_at >= ? AND d.created_at < ?${who}`;
    const methods = db.prepare(`SELECT p.method AS method, COALESCE(SUM(p.amount_fils), 0) AS amount_fils ${pay} GROUP BY p.method`).all(...args);
    let users;
    if (admin) {
      const by = new Map();
      for (const r of db.prepare(`SELECT d.user_name AS user_name, COUNT(*) AS count, COALESCE(SUM(d.total_fils), 0) AS total_fils ${base} GROUP BY d.user_name`).all(...args)) by.set(r.user_name || '', { user_name: r.user_name || 'بلا مستخدم', count: r.count, total_fils: r.total_fils, methods: {} });
      for (const r of db.prepare(`SELECT d.user_name AS user_name, p.method AS method, COALESCE(SUM(p.amount_fils), 0) AS amount_fils ${pay} GROUP BY d.user_name, p.method`).all(...args)) { const u = by.get(r.user_name || ''); if (u) u.methods[r.method] = r.amount_fils; }
      users = [...by.values()].sort((a, b) => b.total_fils - a.total_fils);
    }
    // عمولة اليوم: للمستخدم عمولته هو، وللمدير المجموع وعمولة كل مستخدم.
    const comm = commissionToday(db, admin ? null : me);
    if (users) for (const u of users) u.commission_fils = comm.by_user[u.user_name === 'بلا مستخدم' ? '' : u.user_name] || 0;
    return { date: day.date, shift: day.shift, ...head, methods, users, commission_fils: comm.total_fils, mine: !admin, user_name: admin ? null : me, shift_only: !admin };
  });

  router.get('/api/documents/:id', ({ params }) => loadDocument(db, intParam(params.id)));

  // حذف مستند: يُعكس أثره على المخزون ويبقى في السجل ملغى، ورقمه لا يُعاد استخدامه.
  router.delete('/api/documents/:id', ({ params }) => {
    const id = intParam(params.id);
    const me = currentUser();
    if (me && me.role !== 'admin' && !me.permissions.includes('docs_delete') && !me.permissions.includes('sales_delete')) throw new HttpError(403, 'لا تملك صلاحية حذف المستندات. راجع المدير.');
    const doc = db.prepare('SELECT * FROM documents WHERE id = ?').get(id);
    if (!doc) throw notFound('المستند غير موجود');
    if (doc.type === 'stocktake') throw bad('سند الجرد لا يُحذف. لتصحيحه أعد جرد المادة.');
    if (me && me.role !== 'admin' && !me.permissions.includes('docs_delete') && !(doc.type === 'sale' && me.permissions.includes('sales_delete'))) {
      throw new HttpError(403, doc.type === 'sale' ? 'لا تملك صلاحية «حذف فاتورة مبيعات». راجع المدير.' : 'لا تملك صلاحية «حذف المستندات». راجع المدير.');
    }
    tx(db, () => {
      reverseDocument(db, doc);
      db.prepare("UPDATE documents SET status = 'void' WHERE id = ?").run(id);
      audit(db, { entity: 'documents', entityId: id, action: 'delete', before: { type: doc.type, number: doc.number, total_fils: doc.total_fils } });
    });
    return { ok: true, number: doc.number, type_label: TYPE_LABEL[doc.type] };
  });

  // تنبيهات النظام: المنتهي، قريب الانتهاء، حد الطلب، واستحقاقات الموردين.
  router.get('/api/alerts', () => {
    const now = today();
    const soon = new Date(Date.now() + 90 * 86400000).toISOString().slice(0, 10);
    const week = new Date(Date.now() + 7 * 86400000).toISOString().slice(0, 10);
    const one = (sql, ...args) => db.prepare(sql).get(...args);
    const perBox = '(MAX(1, i.strips_per_box) * MAX(1, i.pills_per_strip))';
    const expired = one('SELECT COUNT(DISTINCT item_id) AS n FROM lots WHERE qty_base > 0 AND expiry IS NOT NULL AND expiry < ?', now).n;
    const expiring = one('SELECT COUNT(DISTINCT item_id) AS n FROM lots WHERE qty_base > 0 AND expiry >= ? AND expiry <= ?', now, soon).n;
    const stock = one(
      `SELECT SUM(CASE WHEN i.is_active = 1 AND i.reorder_level > 0 AND COALESCE(st.q, 0) * 1.0 / ${perBox} <= i.reorder_level THEN 1 ELSE 0 END) AS reorder
       FROM items i LEFT JOIN (SELECT item_id, SUM(qty_base) AS q FROM lots GROUP BY item_id) st ON st.item_id = i.id`
    );
    const overdue = one("SELECT COUNT(*) AS n, COALESCE(SUM(total_fils), 0) AS fils FROM documents WHERE type = 'purchase' AND status = 'posted' AND pay_mode = 'credit' AND due_date IS NOT NULL AND due_date < ?", now);
    const due = one("SELECT COUNT(*) AS n, COALESCE(SUM(total_fils), 0) AS fils FROM documents WHERE type = 'purchase' AND status = 'posted' AND pay_mode = 'credit' AND due_date >= ? AND due_date <= ?", now, week);
    const jod = (fils) => (fils / 1000).toFixed(3);
    const alerts = [];
    if (expired) alerts.push({ level: 'error', text: `${expired} مادة لها رصيد منتهي الصلاحية. النظام يمنع بيعها.`, route: 'items' });
    if (overdue.n) alerts.push({ level: 'error', text: `${overdue.n} فاتورة مورد تجاوزت موعد السداد بقيمة ${jod(overdue.fils)}.`, route: 'purchases' });
    if (due.n) alerts.push({ level: 'warning', text: `${due.n} فاتورة مورد تستحق خلال 7 أيام بقيمة ${jod(due.fils)}.`, route: 'purchases' });
    if (expiring) alerts.push({ level: 'warning', text: `${expiring} مادة ينتهي رصيدها خلال 90 يوماً.`, route: 'items' });
    if (stock.reorder) alerts.push({ level: 'warning', text: `${stock.reorder} مادة وصلت حد الطلب.`, route: 'items' });
    return { alerts };
  });
}
