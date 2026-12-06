// كشف الأرباح والخسائر، ملخص حركات الصندوق، البحث السريع، بيانات الرسوم، وتعريف الحسابات.
// كل الاستعلامات تعمل على SQLite و PostgreSQL: أسماء مستعارة بأحرف صغيرة، وبلا دوال خاصة بأحدهما.
import { randomBytes, scryptSync, timingSafeEqual } from 'node:crypto';
import { audit, getSetting, tx } from '../db.js';
import { bad, notFound, intParam, readJson, HttpError } from '../http.js';
import { canSeeCost } from '../context.js';
import { seesAllShifts, shiftSince, businessDay, shiftOfDoc, isAdminUser } from '../shift.js';
import { currentUserName } from '../context.js';

const iso = (d) => d.toISOString().slice(0, 10);
const isDate = (v) => /^\d{4}-\d{2}-\d{2}$/.test(v || '');
// صافي السطر قبل الضريبة وبعد خصم الفاتورة، كما يحسبه كشف الأرباح في Smart Pharmacy.
// الفواتير الجديدة: إجمالي السطر موزَّع عليه خصم الفاتورة وضريبته مسجلة.
// أرشيف Smart: لا يسجل مبلغ الضريبة ولا يوزّع خصم الفاتورة، فيُحسبان من نسبة ضريبة السطر ونسبة الخصم إلى مجموع السطور.
export const LINE_NET = `(CASE WHEN d.legacy = 1 AND l.tax_fils = 0
  THEN CAST(ROUND(l.total_fils * (1.0 - CASE WHEN d.gross_fils > 0 THEN d.invoice_discount_fils * 1.0 / d.gross_fils ELSE 0 END) * 100.0 / (100.0 + l.tax_pct)) AS INTEGER)
  ELSE l.total_fils - l.tax_fils END)`;
// قيمة السطر شاملة الضريبة بعد خصم الفاتورة. «الربح مع الضريبة» = هذه القيمة − الكلفة، و«بدون ضريبة» = LINE_NET − الكلفة.
export const LINE_GROSS = `(CASE WHEN d.legacy = 1 AND l.tax_fils = 0
  THEN CAST(ROUND(l.total_fils * (1.0 - CASE WHEN d.gross_fils > 0 THEN d.invoice_discount_fils * 1.0 / d.gross_fils ELSE 0 END)) AS INTEGER)
  ELSE l.total_fils END)`;
const METHODS = { cash: 'نقدي', credit: 'ذمم', card: 'بطاقة', cliq: 'كليك', wallet: 'محفظة', insurance: 'تأمين', bank: 'تحويل بنكي', cheque: 'شيك' };
export const PARTY_KINDS = { account: 'حساب', customer: 'زبون', bank: 'بنك', supplier: 'مورد', employee: 'موظف', insurance: 'تأمين', pharmacy: 'صيدلية', doctor: 'طبيب' };
const hash = (password, salt) => scryptSync(password, salt, 32).toString('hex');

// هل جدول الحسابات موجود؟ على PostgreSQL يُنشأ بأمر التهيئة ثم النشر، لا عند التشغيل.
const partiesReady = (db) => { try { db.prepare('SELECT id FROM parties LIMIT 1').all(); return true; } catch { return false; } };

// يُستدعى من البيع بالذمم: يمنع حساباً في القائمة السوداء ويتحقق من كلمة سر الحساب إن وُضعت.
export function checkCreditParty(db, name, password) {
  let p;
  try { p = db.prepare('SELECT * FROM parties WHERE name = ? COLLATE NOCASE AND is_active = 1').get(name); } catch { return; }
  if (!p) return;
  if (p.is_blacklisted) throw bad(`الحساب «${p.name}» في القائمة السوداء ولا يُباع له بالذمم.`, 'party_name');
  if (p.pass_hash) {
    const given = Buffer.from(hash(String(password ?? ''), p.salt), 'hex');
    const want = Buffer.from(p.pass_hash, 'hex');
    if (!password || given.length !== want.length || !timingSafeEqual(given, want)) throw bad(`اكتب كلمة سر الحساب «${p.name}»`, 'account_password');
  }
}

export function registerInsights(router, db) {
  const all = (sql, args = {}) => db.prepare(sql).all(args);
  const one = (sql, args = {}) => db.prepare(sql).get(args);
  const range = (query) => {
    const today = iso(new Date());
    return { from: isDate(query.get('from')) ? query.get('from') : `${today.slice(0, 7)}-01`, to: isDate(query.get('to')) ? query.get('to') : today };
  };

  // ---------- كشف الأرباح والخسائر (بترتيب Smart Pharmacy) ----------
  router.get('/api/reports-x/profit-loss', ({ query }) => {
    const { from, to } = range(query);
    const args = { from, to };
    const extra = [];
    const user = (query.get('user') || '').trim();
    const party = (query.get('party') || '').trim();
    const method = (query.get('method') || '').trim();
    if (user) { extra.push('d.user_name LIKE :user'); args.user = `%${user}%`; }
    if (party) { extra.push('d.party_name LIKE :party'); args.party = `%${party}%`; }
    if (METHODS[method] || method === 'split') { extra.push('d.pay_mode = :method'); args.method = method; }
    const where = (type) => `d.type = '${type}' AND d.status = 'posted' AND d.doc_date BETWEEN :from AND :to${extra.length ? ` AND ${extra.join(' AND ')}` : ''}`;
    const lines = (type) => one(
      `SELECT COALESCE(SUM(${LINE_NET}), 0) AS net, COALESCE(SUM(l.cost_fils), 0) AS cost, COALESCE(SUM(${LINE_GROSS}), 0) AS gross
       FROM document_lines l JOIN documents d ON d.id = l.document_id WHERE ${where(type)}`, args);
    const heads = (type) => one(`SELECT COUNT(*) AS n FROM documents d WHERE ${where(type)}`, args);
    const s = lines('sale');
    const r = lines('sale_return');
    const sh = heads('sale');
    const rh = heads('sale_return');
    const dispose = one(`SELECT COALESCE(SUM(d.cost_fils), 0) AS c FROM documents d WHERE ${where('dispose')}`, args).c;
    // المصاريف لا ترتبط بعميل أو طريقة دفع، فتُحسب بفلتر التاريخ والمستخدم فقط.
    const eArgs = { from, to };
    let eWhere = '';
    if (user) { eWhere = ' AND user_name LIKE :user'; eArgs.user = `%${user}%`; }
    const expenses = party || args.method ? 0 : one(
      `SELECT COALESCE(SUM(amount_fils), 0) AS a FROM cash_vouchers WHERE status = 'posted' AND type = 'payment' AND kind = 'expense' AND doc_date BETWEEN :from AND :to${eWhere}`, eArgs).a;
    const profit = s.net - s.cost - (r.net - r.cost) - dispose - expenses;
    const out = {
      from, to, invoices: sh.n, return_invoices: rh.n,
      sales_fils: s.net, cost_fils: s.cost, returns_fils: r.net, returns_cost_fils: r.cost, dispose_fils: dispose, expenses_fils: expenses,
      profit_fils: profit, profit_pct: s.net > 0 ? Math.round((profit * 100000) / s.net) / 1000 : 0,
      // مع الضريبة: المبيعات والمردودات بقيمتها شاملة الضريبة، والباقي كما هو.
      sales_gross_fils: s.gross, returns_gross_fils: r.gross, tax_fils: (s.gross - s.net) - (r.gross - r.net),
      profit_with_tax_fils: profit + (s.gross - s.net) - (r.gross - r.net),
    };
    out.profit_with_tax_pct = s.gross > 0 ? Math.round((out.profit_with_tax_fils * 100000) / s.gross) / 1000 : 0;
    if (!canSeeCost()) throw new HttpError(403, 'لا تملك صلاحية رؤية الكلفة والربح');
    return out;
  });

  // ---------- بيانات الرسوم: مبيعات وربح وعدد فواتير ومشتريات حسب اليوم أو الشهر ----------
  router.get('/api/reports-x/series', ({ query }) => {
    const { from, to } = range(query);
    const key = query.get('group') === 'month' ? 'substr(d.doc_date, 1, 7)' : 'd.doc_date';
    const sales = all(
      `SELECT ${key} AS k, COUNT(DISTINCT d.id) AS invoices, SUM(l.total_fils) AS total_fils, SUM(${LINE_NET}) AS net_fils, SUM(${LINE_GROSS}) AS gross_fils, SUM(l.cost_fils) AS cost_fils
       FROM document_lines l JOIN documents d ON d.id = l.document_id
       WHERE d.type = 'sale' AND d.status = 'posted' AND d.doc_date BETWEEN :from AND :to GROUP BY ${key} ORDER BY ${key}`, { from, to });
    const purchases = all(
      `SELECT ${key} AS k, COUNT(*) AS invoices, SUM(d.total_fils) AS total_fils FROM documents d
       WHERE d.type = 'purchase' AND d.status = 'posted' AND d.doc_date BETWEEN :from AND :to GROUP BY ${key} ORDER BY ${key}`, { from, to });
    const methods = all(
      `SELECT p.method AS method, SUM(p.amount_fils) AS amount_fils FROM document_payments p JOIN documents d ON d.id = p.document_id
       WHERE d.type = 'sale' AND d.status = 'posted' AND d.doc_date BETWEEN :from AND :to GROUP BY p.method`, { from, to });
    const byPay = all(
      `SELECT d.pay_mode AS method, SUM(d.total_fils) AS amount_fils FROM documents d
       WHERE d.type = 'sale' AND d.status = 'posted' AND d.doc_date BETWEEN :from AND :to GROUP BY d.pay_mode`, { from, to });
    const keys = [...new Set([...sales.map((x) => x.k), ...purchases.map((x) => x.k)])].sort();
    const sMap = new Map(sales.map((x) => [x.k, x]));
    const pMap = new Map(purchases.map((x) => [x.k, x]));
    const cost = canSeeCost();
    return {
      from, to, group: key === 'd.doc_date' ? 'day' : 'month',
      points: keys.map((k) => {
        const a = sMap.get(k) || {};
        return { k, invoices: a.invoices || 0, sales_fils: a.total_fils || 0, net_fils: a.net_fils || 0,
          ...(cost ? { gain_fils: (a.net_fils || 0) - (a.cost_fils || 0), gain_with_tax_fils: (a.gross_fils || 0) - (a.cost_fils || 0) } : {}), purchases_fils: pMap.get(k)?.total_fils || 0 };
      }),
      // الأرشيف بلا تفصيل دفعات: يُستعمل نوع الدفع المسجل على الفاتورة.
      methods: (methods.length ? methods : byPay).map((m) => ({ ...m, label: METHODS[m.method] || (m.method === 'split' ? 'مقسّم' : m.method) })),
    };
  });

  // ---------- ملخص حركات الصندوق: للوردية الحالية أو لفترة ----------
  router.get('/api/cash-summary', ({ query }) => {
    const mine = !seesAllShifts();
    const byShift = mine || query.get('shift') === '1' || !isDate(query.get('from'));
    const since = shiftSince(db);
    const { from, to } = range(query);
    // غير المدير: حركته هو فقط في يوم العمل الحالي (من 7 صباحاً). المدير: الكل، باليوم أو بالفترة.
    const own = mine;
    const args = byShift ? { since, ...(own ? { me: currentUserName() || '' } : {}) } : { from, to };
    const docWhen = byShift ? `d.created_at >= :since AND d.legacy = 0${own ? ' AND d.user_name = :me' : ''}` : 'd.doc_date BETWEEN :from AND :to';
    const vWhen = byShift ? `created_at >= :since${own ? ' AND user_name = :me' : ''}` : 'doc_date BETWEEN :from AND :to';
    const cols = {};
    const add = (row, method, fils) => {
      if (!fils) return;
      const m = METHODS[method] ? method : 'cash';
      cols[m] = cols[m] || {};
      cols[m][row] = (cols[m][row] || 0) + fils;
    };
    const docs = (row, types, field = 'd.total_fils') => {
      for (const x of all(`SELECT d.pay_mode AS m, COALESCE(SUM(${field}), 0) AS n FROM documents d
        WHERE d.type IN (${types.map((t) => `'${t}'`).join(',')}) AND d.status = 'posted' AND ${docWhen} GROUP BY d.pay_mode`, args)) add(row, x.m === 'none' ? 'cash' : x.m, x.n);
    };
    docs('purchases', ['purchase']);
    docs('purchase_returns', ['purchase_return']);
    // المبيعات بتفصيل الدفعات إن وُجد (الفاتورة المقسّمة تتوزع على طرقها)، وإلا بنوع الدفع المسجل.
    for (const x of all(`SELECT p.method AS m, COALESCE(SUM(p.amount_fils), 0) AS n FROM document_payments p JOIN documents d ON d.id = p.document_id
      WHERE d.type = 'sale' AND d.status = 'posted' AND ${docWhen} GROUP BY p.method`, args)) add('sales', x.m, x.n);
    for (const x of all(`SELECT d.pay_mode AS m, COALESCE(SUM(d.total_fils), 0) AS n FROM documents d
      WHERE d.type = 'sale' AND d.status = 'posted' AND ${docWhen} AND NOT EXISTS (SELECT 1 FROM document_payments p WHERE p.document_id = d.id) GROUP BY d.pay_mode`, args)) add('sales', x.m, x.n);
    docs('sales_discount', ['sale'], 'd.invoice_discount_fils');
    docs('sales_line_discount', ['sale'], 'd.line_discount_fils');
    docs('sale_returns', ['sale_return']);
    for (const x of all(`SELECT type AS t, kind AS k, method AS m, COALESCE(SUM(amount_fils), 0) AS n FROM cash_vouchers
      WHERE status = 'posted' AND ${vWhen} GROUP BY type, kind, method`, args)) {
      add(x.t === 'receipt' ? 'receipts' : x.k === 'owner' ? 'cash_out' : 'payments', x.m, x.n);
    }
    // قيود اليومية اليدوية على حساب الصندوق.
    try {
      const j = one(`SELECT COALESCE(SUM(jl.debit_fils), 0) AS debit, COALESCE(SUM(jl.credit_fils), 0) AS credit FROM journal_lines jl JOIN journal_entries je ON je.id = jl.entry_id
        WHERE jl.account = '1101' AND ${byShift ? 'je.created_at > :since' : 'je.doc_date BETWEEN :from AND :to'}`, args);
      add('journal_debit', 'cash', j.debit);
      add('journal_credit', 'cash', j.credit);
    } catch { /* لا قيود يدوية */ }
    const last = byShift ? db.prepare('SELECT kept_fils FROM shift_closes ORDER BY id DESC LIMIT 1').get() : null;
    const opening = byShift && !own ? (last ? last.kept_fils : Number(getSetting(db, 'cash_float_fils', '200000'))) : 0;
    const order = Object.keys(METHODS).filter((m) => cols[m] || m === 'cash' || m === 'credit' || m === 'card');
    const rows = [
      ['purchases', 'مجموع فواتير المشتريات', -1], ['purchase_returns', 'مجموع فواتير مردودات المشتريات', 1], ['sales', 'مجموع فواتير المبيعات', 1],
      ['sales_discount', 'مجموع خصم المبيعات', 0], ['sales_line_discount', 'مجموع خصم المبيعات - سطري', 0], ['sale_returns', 'مجموع فواتير مردودات المبيعات', -1],
      ['payments', 'مجموع المدفوعات', -1], ['receipts', 'مجموع المقبوضات', 1], ['cash_out', 'سحب من الصندوق', -1], ['cash_in', 'إيداع في الصندوق', 1],
      ['journal_debit', 'قيود مدين', 1], ['journal_credit', 'قيود دائن', -1],
    ];
    const balance = {};
    for (const m of order) balance[m] = (m === 'cash' ? opening : 0) + rows.reduce((s, [k, , sign]) => s + sign * (cols[m]?.[k] || 0), 0);
    return {
      own: byShift && own, user_name: byShift && own ? currentUserName() : null, day: byShift ? businessDay(db).date : null,
      mode: byShift ? 'shift' : 'range', since: byShift ? since : null, from: byShift ? null : from, to: byShift ? null : to, restricted: mine,
      opening_fils: opening, methods: order.map((m) => ({ key: m, label: METHODS[m] })),
      rows: rows.map(([key, label, sign]) => ({ key, label, sign, values: Object.fromEntries(order.map((m) => [m, cols[m]?.[key] || 0])) })),
      balance,
    };
  });

  // ---------- مبيعات كل وردية لكل يوم (للمدير): الصباحية 7 ص - 4 م، والمسائية 4 م - 1 بعد منتصف الليل ----------
  router.get('/api/reports-x/shifts', ({ query }) => {
    if (!isAdminUser()) throw new HttpError(403, 'تقرير الورديات للمدير فقط.');
    const { from, to } = range(query);
    // هامش يوم من كل جهة: فاتورة بعد منتصف الليل تُحسب على يوم العمل السابق.
    const shift = (iso, n) => new Date(Date.parse(`${iso}T00:00:00Z`) + n * 86400000).toISOString().slice(0, 10);
    const days = new Map();
    const users = new Map();
    for (const d of all(`SELECT d.doc_date, d.doc_time, d.created_at, d.legacy, d.total_fils, d.user_name FROM documents d
      WHERE d.type = 'sale' AND d.status = 'posted' AND d.doc_date BETWEEN :a AND :b`, { a: shift(from, -1), b: shift(to, 1) })) {
      const s = shiftOfDoc(db, d);
      if (s.date < from || s.date > to) continue;
      const key = s.shift || 'unknown';
      if (!days.has(s.date)) days.set(s.date, { date: s.date, morning_fils: 0, evening_fils: 0, unknown_fils: 0, morning_count: 0, evening_count: 0, unknown_count: 0 });
      const row = days.get(s.date);
      row[`${key}_fils`] += d.total_fils; row[`${key}_count`] += 1;
      const name = d.user_name || 'بلا مستخدم';
      if (!users.has(name)) users.set(name, { user_name: name, morning_fils: 0, evening_fils: 0, unknown_fils: 0, count: 0 });
      const u = users.get(name);
      u[`${key}_fils`] += d.total_fils; u.count += 1;
    }
    const rows = [...days.values()].sort((a, b) => a.date.localeCompare(b.date));
    const sum = (k) => rows.reduce((n, r) => n + r[k], 0);
    return {
      from, to, days: rows, users: [...users.values()].sort((a, b) => (b.morning_fils + b.evening_fils + b.unknown_fils) - (a.morning_fils + a.evening_fils + a.unknown_fils)),
      totals: { morning_fils: sum('morning_fils'), evening_fils: sum('evening_fils'), unknown_fils: sum('unknown_fils'), morning_count: sum('morning_count'), evening_count: sum('evening_count') },
    };
  });

  // ---------- البحث السريع من شاشة البيع: مادة أو فاتورة بحقل محدد ----------
  const ITEM_FIELDS = {
    name: 'i.name LIKE :q', code: '(i.code LIKE :q OR EXISTS (SELECT 1 FROM item_barcodes b WHERE b.item_id = i.id AND b.barcode LIKE :q))',
    supplier: 's.name LIKE :q', group: 'c.name LIKE :q', scientific: 'sn.name LIKE :q', location: 'sh.name LIKE :q',
  };
  const DOC_FIELDS = {
    number: 'd.number LIKE :q', ref: 'd.ref_no LIKE :q', party: 'd.party_name LIKE :q', form: 'd.approval_no LIKE :q', user: 'd.user_name LIKE :q',
    date: 'd.doc_date = :exact', total: 'd.total_fils = :fils',
  };
  router.get('/api/quick-search', ({ query }) => {
    const kind = query.get('kind') === 'invoice' ? 'invoice' : 'item';
    const q = (query.get('q') || '').trim();
    const field = query.get('field') || (kind === 'item' ? 'name' : 'number');
    if (!q) return { kind, field, rows: [] };
    if (kind === 'item') {
      const cond = ITEM_FIELDS[field];
      if (!cond) throw bad('حقل البحث غير معروف');
      const rows = all(
        `SELECT i.id, i.code, i.name, i.sale_fils, s.name AS supplier, c.name AS category, sn.name AS scientific, sh.name AS shelf,
                COALESCE((SELECT SUM(qty_base) FROM lots WHERE item_id = i.id), 0) * 1.0 / (MAX(1, i.strips_per_box) * MAX(1, i.pills_per_strip)) AS boxes
         FROM items i LEFT JOIN suppliers s ON s.id = i.supplier_id LEFT JOIN categories c ON c.id = i.category_id
              LEFT JOIN scientific_names sn ON sn.id = i.scientific_id LEFT JOIN shelves sh ON sh.id = i.shelf_id
         WHERE i.is_active = 1 AND ${cond} ORDER BY i.name LIMIT 80`, { q: `%${q}%` });
      return { kind, field, rows };
    }
    const cond = DOC_FIELDS[field];
    if (!cond) throw bad('حقل البحث غير معروف');
    const args = {};
    if (field === 'date') {
      const m = /^(\d{1,2})[/.-](\d{1,2})[/.-](\d{4})$/.exec(q);
      args.exact = m ? `${m[3]}-${m[2].padStart(2, '0')}-${m[1].padStart(2, '0')}` : q;
      if (!isDate(args.exact)) throw bad('اكتب التاريخ هكذا: 2026-12-04 أو 04/12/2026');
    } else if (field === 'total') {
      args.fils = Math.round(Number(q) * 1000);
      if (!Number.isFinite(args.fils)) throw bad('اكتب المجموع رقماً');
    } else args.q = `%${q}%`;
    let shift = '';
    if (!seesAllShifts()) { shift = ' AND d.created_at >= :since AND d.legacy = 0 AND d.user_name = :me'; args.since = shiftSince(db); args.me = currentUserName() || ''; }
    const rows = all(
      `SELECT d.id, d.type, d.number, d.doc_date, d.doc_time, d.ref_no, d.party_name, d.approval_no, d.user_name, d.pay_mode, d.total_fils
       FROM documents d WHERE d.status = 'posted' AND d.type IN ('sale', 'sale_return') AND ${cond}${shift} ORDER BY d.id DESC LIMIT 80`, args);
    return { kind, field, rows, restricted: !seesAllShifts() };
  });

  // ---------- تعريف الحسابات ----------
  const publicParty = (p) => p && {
    id: p.id, name: p.name, name_en: p.name_en, kind: p.kind, kind_label: PARTY_KINDS[p.kind] || p.kind, parent_name: p.parent_name, code: p.code,
    account_no: p.account_no, card_no: p.card_no, phone: p.phone, opening_debit_fils: p.opening_debit_fils, opening_credit_fils: p.opening_credit_fils,
    is_main: !!p.is_main, is_vip: !!p.is_vip, is_blacklisted: !!p.is_blacklisted, is_private: !!p.is_private, has_password: !!p.pass_hash,
    hakeem_ref: p.hakeem_ref, notes: p.notes, is_active: !!p.is_active,
  };
  const needParties = () => {
    if (!partiesReady(db)) throw new HttpError(503, 'جدول الحسابات غير مُنشأ في قاعدة البيانات بعد. على Replit نفّذ: npm run db:prepare:dev ثم انشر (Publish) ليُضاف للإنتاج.');
  };
  function cleanParty(b) {
    const text = (v, max = 200) => String(v ?? '').trim().slice(0, max) || null;
    const name = text(b.name);
    if (!name) throw bad('اكتب اسم الحساب بالعربية', 'name');
    const money = (v, label) => {
      const n = Math.round(Number(v || 0));
      if (!Number.isFinite(n) || n < 0) throw bad(`${label} غير صحيح`);
      return n;
    };
    return {
      name, name_en: text(b.name_en), kind: PARTY_KINDS[b.kind] ? b.kind : 'customer', parent_name: text(b.parent_name), code: text(b.code, 40),
      account_no: text(b.account_no, 40), card_no: text(b.card_no, 60), phone: text(b.phone, 40),
      opening_debit_fils: money(b.opening_debit_fils, 'الرصيد المدين'), opening_credit_fils: money(b.opening_credit_fils, 'الرصيد الدائن'),
      is_main: b.is_main ? 1 : 0, is_vip: b.is_vip ? 1 : 0, is_blacklisted: b.is_blacklisted ? 1 : 0, is_private: b.is_private ? 1 : 0,
      hakeem_ref: text(b.hakeem_ref, 120), notes: text(b.notes, 1000), is_active: b.is_active === false ? 0 : 1,
    };
  }
  // الرصيد الافتتاحي للزبون يدخل في كشف الذمم المدينة.
  function syncOpening(p) {
    if (p.kind !== 'customer') return;
    db.prepare("DELETE FROM account_openings WHERE kind = 'customer' AND party_name = ?").run(p.name);
    const amount = p.opening_debit_fils - p.opening_credit_fils;
    if (amount) db.prepare("INSERT INTO account_openings (kind, party_name, amount_fils, as_of) VALUES ('customer', ?, ?, ?)").run(p.name, amount, iso(new Date()));
  }
  router.get('/api/parties', ({ query }) => {
    needParties();
    const q = (query.get('q') || '').trim();
    const kind = PARTY_KINDS[query.get('kind')] ? query.get('kind') : '';
    const rows = db.prepare(`SELECT * FROM parties WHERE (? = '' OR kind = ?) AND (? = '' OR name LIKE ? OR name_en LIKE ? OR code LIKE ? OR card_no LIKE ? OR phone LIKE ?)
      ORDER BY name LIMIT 1000`).all(kind, kind, q, `%${q}%`, `%${q}%`, `%${q}%`, `%${q}%`, `%${q}%`);
    return { kinds: PARTY_KINDS, total: db.prepare('SELECT COUNT(*) AS n FROM parties').get().n, rows: rows.map(publicParty) };
  });
  router.post('/api/parties', async ({ req }) => {
    needParties();
    const b = await readJson(req);
    const p = cleanParty(b);
    if (db.prepare('SELECT 1 FROM parties WHERE name = ? COLLATE NOCASE AND kind = ?').get(p.name, p.kind)) throw bad('الحساب معرَّف من قبل بهذا الاسم والنوع', 'name');
    const password = String(b.password ?? '');
    const salt = password ? randomBytes(16).toString('hex') : null;
    const id = tx(db, () => {
      const { lastInsertRowid } = db.prepare(`INSERT INTO parties (name, name_en, kind, parent_name, code, account_no, card_no, phone, opening_debit_fils, opening_credit_fils,
        is_main, is_vip, is_blacklisted, is_private, pass_hash, salt, hakeem_ref, notes, is_active) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
        .run(p.name, p.name_en, p.kind, p.parent_name, p.code, p.account_no, p.card_no, p.phone, p.opening_debit_fils, p.opening_credit_fils,
          p.is_main, p.is_vip, p.is_blacklisted, p.is_private, password ? hash(password, salt) : null, salt, p.hakeem_ref, p.notes, p.is_active);
      syncOpening(p);
      audit(db, { entity: 'parties', entityId: Number(lastInsertRowid), action: 'create', after: { name: p.name, kind: p.kind } });
      return Number(lastInsertRowid);
    });
    return publicParty(db.prepare('SELECT * FROM parties WHERE id = ?').get(id));
  });
  router.put('/api/parties/:id', async ({ req, params }) => {
    needParties();
    const id = intParam(params.id);
    const old = db.prepare('SELECT * FROM parties WHERE id = ?').get(id);
    if (!old) throw notFound('الحساب غير موجود');
    const b = await readJson(req);
    const p = cleanParty(b);
    if (db.prepare('SELECT 1 FROM parties WHERE name = ? COLLATE NOCASE AND kind = ? AND id <> ?').get(p.name, p.kind, id)) throw bad('الاسم مستخدم لحساب آخر من النوع نفسه', 'name');
    // كلمة السر: نص جديد يبدّلها، و clear_password يزيلها، وتركها فارغة يبقيها.
    let passHash = old.pass_hash;
    let salt = old.salt;
    if (b.clear_password) { passHash = null; salt = null; } else if (b.password) { salt = randomBytes(16).toString('hex'); passHash = hash(String(b.password), salt); }
    tx(db, () => {
      db.prepare(`UPDATE parties SET name = ?, name_en = ?, kind = ?, parent_name = ?, code = ?, account_no = ?, card_no = ?, phone = ?, opening_debit_fils = ?, opening_credit_fils = ?,
        is_main = ?, is_vip = ?, is_blacklisted = ?, is_private = ?, pass_hash = ?, salt = ?, hakeem_ref = ?, notes = ?, is_active = ? WHERE id = ?`)
        .run(p.name, p.name_en, p.kind, p.parent_name, p.code, p.account_no, p.card_no, p.phone, p.opening_debit_fils, p.opening_credit_fils,
          p.is_main, p.is_vip, p.is_blacklisted, p.is_private, passHash, salt, p.hakeem_ref, p.notes, p.is_active, id);
      if (old.kind === 'customer' && old.name !== p.name) db.prepare("DELETE FROM account_openings WHERE kind = 'customer' AND party_name = ?").run(old.name);
      syncOpening(p);
      audit(db, { entity: 'parties', entityId: id, action: 'update', before: { name: old.name }, after: { name: p.name, kind: p.kind } });
    });
    return publicParty(db.prepare('SELECT * FROM parties WHERE id = ?').get(id));
  });
  router.delete('/api/parties/:id', ({ params }) => {
    needParties();
    const id = intParam(params.id);
    const old = db.prepare('SELECT * FROM parties WHERE id = ?').get(id);
    if (!old) throw notFound('الحساب غير موجود');
    const used = db.prepare("SELECT COUNT(*) AS n FROM documents WHERE party_name = ? COLLATE NOCASE AND status = 'posted'").get(old.name).n;
    if (used) throw bad(`للحساب ${used} مستنداً. أوقفه بدل حذفه ليبقى كشفه.`);
    tx(db, () => {
      db.prepare('DELETE FROM parties WHERE id = ?').run(id);
      if (old.kind === 'customer') db.prepare("DELETE FROM account_openings WHERE kind = 'customer' AND party_name = ?").run(old.name);
      audit(db, { entity: 'parties', entityId: id, action: 'delete', before: { name: old.name } });
    });
    return { ok: true };
  });
}

// ينقل تعريف الحسابات من نسخة Smart (جدول ACCOUNTS). الأسماء فقط وخصائصها؛ كلمات السر لا تُنقل.
const SMART_KIND = { 1: 'account', 2: 'customer', 3: 'bank', 4: 'supplier', 5: 'employee', 6: 'doctor', 7: 'insurance', 8: 'pharmacy' };
export function importSmartParties(db, accounts, details = []) {
  if (!partiesReady(db)) return 0;
  const fils = (v) => Math.round((Number(v) || 0) * 1000);
  const clean = (v) => String(v ?? '').trim() || null;
  const names = new Map(accounts.map((a) => [a.ORDERNO, clean(a.ACCOUNTNAME)]));
  const detail = new Map(details.map((d) => [d.ACCOUNTORDERS, d]));
  db.prepare('DELETE FROM parties').run();
  const insert = db.prepare(`INSERT INTO parties (name, name_en, kind, parent_name, code, account_no, card_no, phone, opening_debit_fils, opening_credit_fils, is_main, is_vip, is_blacklisted, is_private, notes)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`);
  let n = 0;
  for (const a of accounts) {
    const name = clean(a.ACCOUNTNAME);
    if (!name) continue;
    const d = detail.get(a.ORDERNO) || {};
    insert.run(name, clean(a.ENGACCOUNTNAME), SMART_KIND[Number(a.ACCOUNTTYPE)] || 'account', names.get(a.PARENTORDERS) || null, clean(a.CODE),
      a.ACCOUNTNO === null || a.ACCOUNTNO === undefined ? null : String(a.ACCOUNTNO), clean(d.CARDNO), clean(d.MOBILE) || clean(d.PHONE1),
      Math.max(0, fils(a.INITDEBIT)), Math.max(0, fils(a.INITCREDIT)), Number(a.ACCOUNTLEVEL) <= 1 ? 1 : 0, Number(a.SUPERCUSTOMER) ? 1 : 0,
      Number(a.BLACKLIST) ? 1 : 0, Number(a.PRIVATEACCOUNT) ? 1 : 0, clean(a.NOTES));
    n++;
  }
  return n;
}

// شركات التأمين من Smart (حسابات النوع 7): تُعرَّف في شاشة التأمين، وتُربط بها فواتير الذمم المنقولة.
// أرصدتها منقولة أصلاً ضمن الذمم المدينة بأسمائها، فتظهر ذمة كل شركة في شاشة التأمين.
export function importSmartInsurers(db, accounts) {
  const names = [...new Set(accounts.filter((a) => Number(a.ACCOUNTTYPE) === 7).map((a) => String(a.ACCOUNTNAME ?? '').trim()).filter(Boolean))];
  const pct = Number(getSetting(db, 'insurance_discount_pct', '6')) || 0;
  let added = 0;
  for (const name of names) {
    let row = db.prepare('SELECT id FROM insurance_companies WHERE name = ? COLLATE NOCASE').get(name);
    if (!row) {
      const id = Number(db.prepare('INSERT INTO insurance_companies (name) VALUES (?)').run(name).lastInsertRowid);
      db.prepare("INSERT INTO insurance_classes (company_id, name, copay_pct, discount_pct) VALUES (?, 'عام', 0, ?)").run(id, pct);
      row = { id };
      added++;
    }
    db.prepare("UPDATE documents SET insurance_company_id = ? WHERE legacy = 1 AND type IN ('sale', 'sale_return') AND party_name = ? AND insurance_company_id IS NULL").run(row.id, name);
  }
  return added;
}
