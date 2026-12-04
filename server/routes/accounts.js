// الذمم والشيكات: أرصدة الموردين والعملاء من مستندات البرنامج الجديد مع رصيد افتتاحي، وسجل الشيكات وحالاتها.
// أرشيف Smart لا يدخل في الأرصدة (دفعاته غير منقولة): الرصيد الافتتاحي يمثل ما قبله.
import { audit, tx } from '../db.js';
import { bad, notFound, intParam, readJson } from '../http.js';
import { currentUserName } from '../context.js';

const today = () => new Date().toISOString().slice(0, 10);
export const CHEQUE_STATUS = { pending: 'في الصندوق', deposited: 'مودَع في البنك', collected: 'محصَّل', returned: 'مرتجع', endorsed: 'مجيَّر', paid: 'مصروف' };
// الانتقالات المسموحة لكل اتجاه.
const NEXT = {
  in: { pending: ['deposited', 'endorsed', 'returned'], deposited: ['collected', 'returned'], returned: ['pending'], collected: [], endorsed: ['returned'] },
  out: { pending: ['paid', 'returned'], paid: [], returned: ['pending'] },
};

// رصيد كل مورد: افتتاحي + مشتريات آجلة − مرتجعات آجلة − دفعات.
export const PAYABLES_SQL = `
  SELECT s.id AS supplier_id, s.name AS supplier,
         COALESCE((SELECT amount_fils FROM account_openings WHERE kind = 'supplier' AND supplier_id = s.id), 0) AS opening_fils,
         COALESCE((SELECT SUM(total_fils) FROM documents WHERE supplier_id = s.id AND type IN ('purchase','stock_in') AND pay_mode = 'credit' AND status = 'posted' AND legacy = 0), 0) AS purchases_fils,
         COALESCE((SELECT SUM(total_fils) FROM documents WHERE supplier_id = s.id AND type = 'purchase_return' AND pay_mode = 'credit' AND status = 'posted' AND legacy = 0), 0) AS returns_fils,
         COALESCE((SELECT SUM(amount_fils) FROM cash_vouchers WHERE supplier_id = s.id AND type = 'payment' AND kind = 'supplier' AND status = 'posted'), 0) AS paid_fils
  FROM suppliers s`;

// رصيد كل عميل (باسم الحساب): افتتاحي + مبيعات ذمم − مرتجعات ذمم − تحصيلات.
export const RECEIVABLES_SQL = `
  WITH names AS (
    SELECT party_name AS name FROM documents WHERE party_name IS NOT NULL AND party_name <> '' AND legacy = 0 AND status = 'posted' AND type IN ('sale','sale_return')
    UNION SELECT party_name FROM cash_vouchers WHERE kind = 'customer' AND status = 'posted' AND party_name IS NOT NULL
    UNION SELECT party_name FROM account_openings WHERE kind = 'customer')
  SELECT n.name AS party_name,
         COALESCE((SELECT amount_fils FROM account_openings WHERE kind = 'customer' AND party_name = n.name), 0) AS opening_fils,
         COALESCE((SELECT SUM(p.amount_fils) FROM document_payments p JOIN documents d ON d.id = p.document_id WHERE d.type = 'sale' AND d.status = 'posted' AND d.legacy = 0 AND p.method = 'credit' AND d.party_name = n.name COLLATE NOCASE), 0) AS sales_fils,
         COALESCE((SELECT SUM(total_fils) FROM documents WHERE type = 'sale_return' AND status = 'posted' AND legacy = 0 AND pay_mode = 'credit' AND party_name = n.name COLLATE NOCASE), 0) AS returns_fils,
         COALESCE((SELECT SUM(amount_fils) FROM cash_vouchers WHERE type = 'receipt' AND kind = 'customer' AND status = 'posted' AND party_name = n.name COLLATE NOCASE), 0) AS received_fils
  FROM (SELECT DISTINCT name COLLATE NOCASE AS name FROM names) n`;

export function registerAccounts(router, db) {
  const all = (sql, ...a) => db.prepare(sql).all(...a);
  const one = (sql, ...a) => db.prepare(sql).get(...a);

  router.get('/api/accounts/payables', () =>
    all(`SELECT *, opening_fils + purchases_fils - returns_fils - paid_fils AS balance_fils FROM (${PAYABLES_SQL}) WHERE opening_fils <> 0 OR purchases_fils <> 0 OR paid_fils <> 0 OR returns_fils <> 0 ORDER BY balance_fils DESC`));

  router.get('/api/accounts/receivables', () =>
    all(`SELECT *, opening_fils + sales_fils - returns_fils - received_fils AS balance_fils FROM (${RECEIVABLES_SQL}) ORDER BY balance_fils DESC`));

  // كشف حساب: حركات مرتبة مع الرصيد الجاري.
  router.get('/api/accounts/statement', ({ query }) => {
    const kind = query.get('kind') === 'customer' ? 'customer' : 'supplier';
    let rows;
    let title;
    if (kind === 'supplier') {
      const s = one('SELECT id, name FROM suppliers WHERE id = ?', Number(query.get('supplier_id')));
      if (!s) throw notFound('المورد غير موجود');
      title = s.name;
      rows = all(
        `SELECT as_of AS date, '' AS number, 'رصيد افتتاحي' AS label, amount_fils AS plus_fils, 0 AS minus_fils, 0 AS ord, id FROM account_openings WHERE kind = 'supplier' AND supplier_id = :id
         UNION ALL SELECT doc_date, number, CASE type WHEN 'purchase' THEN 'فاتورة مشتريات آجلة' ELSE 'سند إدخال آجل' END || COALESCE(' (' || ref_no || ')', ''), total_fils, 0, 1, id FROM documents
           WHERE supplier_id = :id AND type IN ('purchase','stock_in') AND pay_mode = 'credit' AND status = 'posted' AND legacy = 0
         UNION ALL SELECT doc_date, number, 'مرتجع شراء', 0, total_fils, 1, id FROM documents WHERE supplier_id = :id AND type = 'purchase_return' AND pay_mode = 'credit' AND status = 'posted' AND legacy = 0
         UNION ALL SELECT doc_date, number, 'دفعة' || COALESCE(' - ' || notes, ''), 0, amount_fils, 2, id FROM cash_vouchers WHERE supplier_id = :id AND type = 'payment' AND kind = 'supplier' AND status = 'posted'
         ORDER BY date, ord, id`, { id: s.id });
    } else {
      const name = String(query.get('party_name') || '').trim();
      if (!name) throw bad('حدد اسم العميل');
      title = name;
      rows = all(
        `SELECT as_of AS date, '' AS number, 'رصيد افتتاحي' AS label, amount_fils AS plus_fils, 0 AS minus_fils, 0 AS ord, id FROM account_openings WHERE kind = 'customer' AND party_name = :n
         UNION ALL SELECT d.doc_date, d.number, 'فاتورة مبيعات ذمم', p.amount_fils, 0, 1, d.id FROM document_payments p JOIN documents d ON d.id = p.document_id
           WHERE d.type = 'sale' AND d.status = 'posted' AND d.legacy = 0 AND p.method = 'credit' AND d.party_name = :n COLLATE NOCASE
         UNION ALL SELECT doc_date, number, 'مرتجع بيع', 0, total_fils, 1, id FROM documents WHERE type = 'sale_return' AND status = 'posted' AND legacy = 0 AND pay_mode = 'credit' AND party_name = :n COLLATE NOCASE
         UNION ALL SELECT doc_date, number, 'تحصيل' || COALESCE(' - ' || notes, ''), 0, amount_fils, 2, id FROM cash_vouchers WHERE type = 'receipt' AND kind = 'customer' AND status = 'posted' AND party_name = :n COLLATE NOCASE
         ORDER BY date, ord, id`, { n: name });
    }
    let balance = 0;
    rows = rows.map((r) => ({ ...r, balance_fils: (balance += r.plus_fils - r.minus_fils) }));
    return { kind, title, rows, balance_fils: balance };
  });

  // الرصيد الافتتاحي: ما قبل بدء العمل على البرنامج. صفر يحذفه.
  router.put('/api/accounts/opening', async ({ req }) => {
    const body = await readJson(req);
    const amount = Math.round(Number(body.amount_fils));
    if (!Number.isFinite(amount)) throw bad('اكتب مبلغ الرصيد الافتتاحي', 'amount');
    const asOf = /^\d{4}-\d{2}-\d{2}$/.test(body.as_of || '') ? body.as_of : today();
    tx(db, () => {
      if (body.kind === 'customer') {
        const name = String(body.party_name ?? '').trim();
        if (!name) throw bad('اكتب اسم العميل', 'party_name');
        db.prepare("DELETE FROM account_openings WHERE kind = 'customer' AND party_name = ?").run(name);
        if (amount) db.prepare("INSERT INTO account_openings (kind, party_name, amount_fils, as_of) VALUES ('customer', ?, ?, ?)").run(name, amount, asOf);
      } else {
        const id = Number(body.supplier_id);
        if (!one('SELECT 1 FROM suppliers WHERE id = ?', id)) throw bad('اختر المورد', 'supplier_id');
        db.prepare("DELETE FROM account_openings WHERE kind = 'supplier' AND supplier_id = ?").run(id);
        if (amount) db.prepare("INSERT INTO account_openings (kind, supplier_id, amount_fils, as_of) VALUES ('supplier', ?, ?, ?)").run(id, amount, asOf);
      }
      audit(db, { entity: 'account_openings', action: 'set', after: { kind: body.kind, supplier_id: body.supplier_id, party_name: body.party_name, amount_fils: amount } });
    });
    return { ok: true };
  });

  // ---------- الشيكات ----------
  const CHEQUE = 'SELECT c.*, s.name AS supplier_name FROM cheques c LEFT JOIN suppliers s ON s.id = c.supplier_id';
  const decorate = (c) => c && { ...c, status_label: CHEQUE_STATUS[c.status], next: NEXT[c.direction][c.status] || [], history: JSON.parse(c.history_json || '[]'), history_json: undefined };

  router.get('/api/cheques', ({ query }) => {
    const status = CHEQUE_STATUS[query.get('status')] ? query.get('status') : null;
    const open = query.get('open') === '1';
    const rows = all(`${CHEQUE} WHERE (? IS NULL OR c.status = ?) AND (? = 0 OR c.status IN ('pending','deposited','endorsed','returned')) ORDER BY c.due_date, c.id LIMIT 1000`, status, status, open ? 1 : 0).map(decorate);
    const sum = (dir, st) => rows.filter((r) => r.direction === dir && st.includes(r.status)).reduce((s, r) => s + r.amount_fils, 0);
    return { rows, labels: CHEQUE_STATUS, in_pending_fils: sum('in', ['pending', 'deposited']), out_pending_fils: sum('out', ['pending']), returned_fils: sum('in', ['returned']) };
  });

  router.post('/api/cheques', async ({ req }) => {
    const b = await readJson(req);
    const direction = b.direction === 'out' ? 'out' : 'in';
    const number = String(b.number ?? '').trim();
    const amount = Math.round(Number(b.amount_fils));
    if (!number) throw bad('اكتب رقم الشيك', 'number');
    if (!Number.isFinite(amount) || amount <= 0) throw bad('اكتب مبلغ الشيك', 'amount');
    if (!/^\d{4}-\d{2}-\d{2}$/.test(b.due_date || '')) throw bad('حدد تاريخ الاستحقاق', 'due_date');
    const supplierId = Number(b.supplier_id) || null;
    const party = String(b.party_name ?? '').trim() || null;
    if (direction === 'out' && !supplierId && !party) throw bad('اختر المورد أو اكتب اسم المستفيد', 'supplier_id');
    if (direction === 'in' && !party) throw bad('اكتب اسم صاحب الشيك', 'party_name');
    const history = [{ at: new Date().toISOString(), status: 'pending', user: currentUserName() }];
    const id = Number(db.prepare('INSERT INTO cheques (direction, number, bank, amount_fils, due_date, party_name, supplier_id, notes, history_json, user_name) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
      .run(direction, number, String(b.bank ?? '').trim() || null, amount, b.due_date, party, supplierId, String(b.notes ?? '').trim() || null, JSON.stringify(history), currentUserName()).lastInsertRowid);
    audit(db, { entity: 'cheques', entityId: id, action: 'create', after: { direction, number, amount_fils: amount } });
    return decorate(one(`${CHEQUE} WHERE c.id = ?`, id));
  });

  // تغيير حالة الشيك: إيداع، تحصيل، إعادة، تجيير، صرف.
  router.post('/api/cheques/:id/status', async ({ req, params }) => {
    const id = intParam(params.id);
    const c = one('SELECT * FROM cheques WHERE id = ?', id);
    if (!c) throw notFound('الشيك غير موجود');
    const b = await readJson(req);
    if (!(NEXT[c.direction][c.status] || []).includes(b.status)) throw bad(`لا يمكن نقل الشيك من «${CHEQUE_STATUS[c.status]}» إلى «${CHEQUE_STATUS[b.status] || b.status}»`);
    const endorsedTo = b.status === 'endorsed' ? String(b.endorsed_to ?? '').trim() : null;
    if (b.status === 'endorsed' && !endorsedTo) throw bad('اكتب اسم من جُيِّر له الشيك', 'endorsed_to');
    const history = [...JSON.parse(c.history_json || '[]'), { at: new Date().toISOString(), status: b.status, user: currentUserName(), note: endorsedTo || String(b.note ?? '').trim() || undefined }];
    db.prepare('UPDATE cheques SET status = ?, endorsed_to = COALESCE(?, endorsed_to), history_json = ? WHERE id = ?').run(b.status, endorsedTo, JSON.stringify(history), id);
    audit(db, { entity: 'cheques', entityId: id, action: 'status', before: { status: c.status }, after: { status: b.status } });
    return decorate(one(`${CHEQUE} WHERE c.id = ?`, id));
  });

  router.delete('/api/cheques/:id', ({ params }) => {
    const id = intParam(params.id);
    const c = one('SELECT * FROM cheques WHERE id = ?', id);
    if (!c) throw notFound('الشيك غير موجود');
    if (c.status !== 'pending') throw bad('يُحذف الشيك وهو «في الصندوق» فقط. بعد أي حركة أعده إلى الصندوق أولاً.');
    db.prepare('DELETE FROM cheques WHERE id = ?').run(id);
    audit(db, { entity: 'cheques', entityId: id, action: 'delete', before: { number: c.number, amount_fils: c.amount_fils } });
    return { ok: true };
  });
}
