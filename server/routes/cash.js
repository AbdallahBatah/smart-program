// الصندوق: سندات القبض والصرف، المصاريف بتصنيفاتها، ملخص الدرج، وإغلاق الوردية.
import { audit, tx, getSetting, setSetting } from '../db.js';
import { bad, notFound, intParam, readJson } from '../http.js';
import { nextNumber } from './documents.js';
import { currentUserName } from '../context.js';
import { seesAllShifts } from '../shift.js';

const KINDS = {
  receipt: { customer: 'تحصيل من ذمة عميل', other: 'قبض آخر' },
  payment: { supplier: 'دفعة لمورد', expense: 'مصروف', owner: 'سحوبات المالك', other: 'صرف آخر' },
};
const METHODS = { cash: 'نقدي', bank: 'تحويل بنكي', cheque: 'شيك' };
const LABEL = { receipt: 'سند قبض', payment: 'سند صرف' };
const today = () => new Date().toISOString().slice(0, 10);
const utcNow = () => new Date().toISOString().slice(0, 19).replace('T', ' ');

export function registerCash(router, db) {
  const one = (sql, ...a) => db.prepare(sql).get(...a);
  const all = (sql, ...a) => db.prepare(sql).all(...a);
  const VOUCHER = `SELECT v.*, c.name AS category_name, s.name AS supplier_name FROM cash_vouchers v
                   LEFT JOIN expense_categories c ON c.id = v.category_id LEFT JOIN suppliers s ON s.id = v.supplier_id`;
  const decorate = (v) => v && { ...v, type_label: LABEL[v.type], kind_label: KINDS[v.type][v.kind], method_label: METHODS[v.method] };

  router.get('/api/cash/meta', () => ({
    kinds: KINDS, methods: METHODS, categories: all('SELECT * FROM expense_categories ORDER BY name'),
    float_fils: Number(getSetting(db, 'cash_float_fils', '200000')),
  }));

  router.post('/api/cash/categories', async ({ req }) => {
    const name = String((await readJson(req)).name ?? '').trim();
    if (!name) throw bad('اكتب اسم التصنيف', 'name');
    if (one('SELECT 1 FROM expense_categories WHERE name = ? COLLATE NOCASE', name)) throw bad('التصنيف موجود', 'name');
    return { id: Number(db.prepare('INSERT INTO expense_categories (name) VALUES (?)').run(name).lastInsertRowid), name };
  });

  router.get('/api/cash/vouchers', ({ query }) => {
    const date = (v) => (/^\d{4}-\d{2}-\d{2}$/.test(v || '') ? v : null);
    const from = date(query.get('from')) || `${today().slice(0, 7)}-01`;
    const to = date(query.get('to')) || today();
    const type = ['receipt', 'payment'].includes(query.get('type')) ? query.get('type') : null;
    const rows = all(`${VOUCHER} WHERE v.status = 'posted' AND v.doc_date BETWEEN ? AND ? AND (? IS NULL OR v.type = ?) ORDER BY v.doc_date DESC, v.id DESC LIMIT 500`, from, to, type, type).map(decorate);
    return { from, to, rows, receipts_fils: rows.filter((r) => r.type === 'receipt').reduce((s, r) => s + r.amount_fils, 0), payments_fils: rows.filter((r) => r.type === 'payment').reduce((s, r) => s + r.amount_fils, 0) };
  });

  function clean(body, existing) {
    const type = existing ? existing.type : body.type;
    if (!KINDS[type]) throw bad('نوع السند غير صحيح');
    const amount = Math.round(Number(body.amount_fils));
    if (!Number.isFinite(amount) || amount <= 0) throw bad('اكتب المبلغ', 'amount');
    const kind = KINDS[type][body.kind] ? body.kind : 'other';
    const method = METHODS[body.method] ? body.method : 'cash';
    const supplierId = Number(body.supplier_id) || null;
    const categoryId = Number(body.category_id) || null;
    const party = String(body.party_name ?? '').trim() || null;
    if (kind === 'supplier' && !supplierId) throw bad('اختر المورد', 'supplier_id');
    if (kind === 'expense' && !categoryId) throw bad('اختر تصنيف المصروف', 'category_id');
    if (kind === 'customer' && !party) throw bad('اكتب اسم العميل', 'party_name');
    const docDate = /^\d{4}-\d{2}-\d{2}$/.test(body.doc_date || '') ? body.doc_date : today();
    return { type, amount, kind, method, supplierId: kind === 'supplier' ? supplierId : null, categoryId: kind === 'expense' ? categoryId : null, party, docDate, notes: String(body.notes ?? '').trim() || null };
  }

  router.post('/api/cash/vouchers', async ({ req }) => {
    const v = clean(await readJson(req));
    const id = tx(db, () => {
      const { seq, number } = nextNumber(db, v.type);
      const { lastInsertRowid } = db.prepare(
        `INSERT INTO cash_vouchers (type, number, seq, doc_date, doc_time, amount_fils, method, kind, category_id, supplier_id, party_name, notes, created_at, user_name)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      ).run(v.type, number, seq, v.docDate, new Date().toTimeString().slice(0, 8), v.amount, v.method, v.kind, v.categoryId, v.supplierId, v.party, v.notes, utcNow(), currentUserName());
      audit(db, { entity: 'cash_vouchers', entityId: Number(lastInsertRowid), action: 'create', after: { number, amount_fils: v.amount } });
      return Number(lastInsertRowid);
    });
    return decorate(one(`${VOUCHER} WHERE v.id = ?`, id));
  });

  router.put('/api/cash/vouchers/:id', async ({ req, params }) => {
    const id = intParam(params.id);
    const old = one("SELECT * FROM cash_vouchers WHERE id = ? AND status = 'posted'", id);
    if (!old) throw notFound('السند غير موجود');
    const v = clean(await readJson(req), old);
    tx(db, () => {
      db.prepare('UPDATE cash_vouchers SET doc_date = ?, amount_fils = ?, method = ?, kind = ?, category_id = ?, supplier_id = ?, party_name = ?, notes = ? WHERE id = ?')
        .run(v.docDate, v.amount, v.method, v.kind, v.categoryId, v.supplierId, v.party, v.notes, id);
      audit(db, { entity: 'cash_vouchers', entityId: id, action: 'update', before: { amount_fils: old.amount_fils }, after: { amount_fils: v.amount } });
    });
    return decorate(one(`${VOUCHER} WHERE v.id = ?`, id));
  });

  router.delete('/api/cash/vouchers/:id', ({ params }) => {
    const id = intParam(params.id);
    const old = one("SELECT * FROM cash_vouchers WHERE id = ? AND status = 'posted'", id);
    if (!old) throw notFound('السند غير موجود');
    tx(db, () => {
      db.prepare("UPDATE cash_vouchers SET status = 'void' WHERE id = ?").run(id);
      audit(db, { entity: 'cash_vouchers', entityId: id, action: 'delete', before: { number: old.number, amount_fils: old.amount_fils } });
    });
    return { ok: true, number: old.number };
  });

  // حركة الدرج النقدي منذ آخر إغلاق وردية.
  function drawer() {
    const last = one('SELECT * FROM shift_closes ORDER BY id DESC LIMIT 1');
    const since = last ? last.closed_at : '2000-01-01 00:00:00';
    const float = last ? last.kept_fils : Number(getSetting(db, 'cash_float_fils', '200000'));
    const sum = (sql) => one(sql, since).n;
    const sales = one("SELECT COUNT(*) AS c, COALESCE(SUM(total_fils), 0) AS n FROM documents WHERE type = 'sale' AND status = 'posted' AND legacy = 0 AND created_at > ?", since);
    const byMethod = all(
      `SELECT p.method, SUM(p.amount_fils) AS amount_fils FROM document_payments p JOIN documents d ON d.id = p.document_id
       WHERE d.type = 'sale' AND d.status = 'posted' AND d.legacy = 0 AND d.created_at > ? GROUP BY p.method`, since);
    const cashSales = byMethod.find((m) => m.method === 'cash')?.amount_fils || 0;
    const cashReturns = sum("SELECT COALESCE(SUM(total_fils), 0) AS n FROM documents WHERE type = 'sale_return' AND status = 'posted' AND legacy = 0 AND pay_mode = 'cash' AND created_at > ?");
    const cashPurchases = sum("SELECT COALESCE(SUM(total_fils), 0) AS n FROM documents WHERE type IN ('purchase','stock_in') AND status = 'posted' AND legacy = 0 AND pay_mode = 'cash' AND created_at > ?");
    const receipts = sum("SELECT COALESCE(SUM(amount_fils), 0) AS n FROM cash_vouchers WHERE type = 'receipt' AND method = 'cash' AND status = 'posted' AND created_at > ?");
    const payments = sum("SELECT COALESCE(SUM(amount_fils), 0) AS n FROM cash_vouchers WHERE type = 'payment' AND method = 'cash' AND status = 'posted' AND created_at > ?");
    return {
      since: last ? last.closed_at : null, float_fils: float, sales_count: sales.c, sales_total_fils: sales.n, by_method: byMethod,
      cash_sales_fils: cashSales, cash_returns_fils: cashReturns, cash_purchases_fils: cashPurchases, receipts_fils: receipts, payments_fils: payments,
      expected_fils: float + cashSales - cashReturns - cashPurchases + receipts - payments,
    };
  }

  router.get('/api/cash/drawer', () => ({ ...drawer(), closes: seesAllShifts() ? all('SELECT * FROM shift_closes ORDER BY id DESC LIMIT 15') : [] }));

  // إغلاق الوردية: يسجل المعدود والفرق، ويبدأ الوردية التالية بما يبقى في الدرج.
  router.post('/api/cash/close', async ({ req }) => {
    const body = await readJson(req);
    const counted = Math.round(Number(body.counted_fils));
    if (!Number.isFinite(counted) || counted < 0) throw bad('اكتب المبلغ المعدود في الدرج', 'counted');
    const d = drawer();
    const kept = body.kept_fils === undefined || body.kept_fils === '' ? Math.min(counted, Number(getSetting(db, 'cash_float_fils', '200000'))) : Math.round(Number(body.kept_fils));
    if (!Number.isFinite(kept) || kept < 0 || kept > counted) throw bad('المبلغ المتروك في الدرج يجب أن يكون بين صفر والمعدود', 'kept');
    const id = tx(db, () => {
      const { lastInsertRowid } = db.prepare(
        'INSERT INTO shift_closes (closed_at, from_at, float_fils, expected_fils, counted_fils, diff_fils, kept_fils, details_json, notes, user_name) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)'
      ).run(utcNow(), d.since, d.float_fils, d.expected_fils, counted, counted - d.expected_fils, kept, JSON.stringify(d), String(body.notes ?? '').trim() || null, String(body.user_name ?? '').trim() || null);
      audit(db, { entity: 'shift_closes', entityId: Number(lastInsertRowid), action: 'create', after: { expected_fils: d.expected_fils, counted_fils: counted } });
      return Number(lastInsertRowid);
    });
    return one('SELECT * FROM shift_closes WHERE id = ?', id);
  });

  router.put('/api/cash/float', async ({ req }) => {
    const v = Math.round(Number((await readJson(req)).float_fils));
    if (!Number.isFinite(v) || v < 0) throw bad('اكتب الرصيد الافتتاحي', 'float');
    setSetting(db, 'cash_float_fils', v);
    return { ok: true };
  });
}
