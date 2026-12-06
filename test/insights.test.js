// الأرباح والخسائر، ملخص الصندوق، البحث السريع، كشف الحركة، تعريف الحسابات، ورؤية الورديات.
import test from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../server/db.js';
import { createApp } from '../server/index.js';
import { translateSql } from '../server/postgres/sql.js';

async function start() {
  const db = openDb(':memory:');
  const { server } = createApp(db, { env: {} });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  const call = async (method, path, body, cookie) => {
    const res = await fetch(base + path, { method, headers: { ...(body ? { 'Content-Type': 'application/json' } : {}), ...(cookie ? { cookie } : {}) }, body: body ? JSON.stringify(body) : undefined });
    return { status: res.status, body: await res.json().catch(() => null), headers: res.headers };
  };
  await call('POST', '/api/suppliers', { name: 'مستودع' });
  // ضريبة 16% (tax_id 2)، كلفة 2.000، بيع 3.480 شامل = 3.000 قبل الضريبة
  const item = (await call('POST', '/api/items', { name: 'PANADOL', supplier_id: 1, tax_id: 2, cost_fils: 2000, sale_fils: 3480, strips_per_box: 1, pills_per_strip: 1, barcodes: ['6251'] })).body;
  await call('POST', '/api/purchases', { type: 'purchase', supplier_id: 1, ref_no: 'P1', pay_mode: 'credit', lines: [{ item_id: item.id, qty: '20', cost_fils: 2000, sale_fils: 3480, expiry: '2099-01-01' }] });
  const lot = db.prepare('SELECT id FROM lots WHERE item_id = ?').get(item.id);
  const sell = (extra = {}, cookie) => call('POST', '/api/sales', { lines: [{ item_id: item.id, lot_id: lot.id, qty: '1' }], ...extra }, cookie);
  return { db, call, item, lot, sell, close: () => new Promise((r) => server.close(r)) };
}

test('كشف الأرباح والخسائر: مبيعات قبل الضريبة ناقص الكلفة والمرتجع والمصاريف', async () => {
  const { call, db, sell, close } = await start();
  try {
    const rate = db.prepare('SELECT rate_pct FROM tax_rates WHERE id = 2').get().rate_pct;
    const s1 = (await sell()).body;
    await sell();
    const pl = (await call('GET', '/api/reports-x/profit-loss')).body;
    const net = Math.round(3480 - (3480 * rate) / (100 + rate));
    assert.equal(pl.sales_fils, net * 2);
    assert.equal(pl.cost_fils, 4000);
    assert.equal(pl.profit_fils, net * 2 - 4000);
    assert.equal(pl.profit_with_tax_fils, pl.profit_fils + pl.tax_fils);
    assert.equal(pl.sales_gross_fils - pl.sales_fils, pl.tax_fils);
    assert.ok(pl.tax_fils > 0);
    assert.equal(pl.profit_pct, Math.round(((net * 2 - 4000) * 100000) / (net * 2)) / 1000);
    const line = db.prepare('SELECT id FROM document_lines WHERE document_id = ?').get(s1.id);
    await call('POST', '/api/sale-returns', { source_id: s1.id, lines: [{ source_line_id: line.id, qty: '1' }] });
    const cat = (await call('POST', '/api/cash/categories', { name: 'كهرباء' })).body;
    await call('POST', '/api/cash/vouchers', { type: 'payment', kind: 'expense', category_id: cat.id, amount_fils: 500, method: 'cash' });
    const after = (await call('GET', '/api/reports-x/profit-loss')).body;
    assert.equal(after.returns_fils, net);
    assert.equal(after.returns_cost_fils, 2000);
    assert.equal(after.expenses_fils, 500);
    assert.equal(after.profit_fils, (net * 2 - 4000) - (net - 2000) - 500);
    // فلتر طريقة الدفع
    assert.equal((await call('GET', '/api/reports-x/profit-loss?method=card')).body.sales_fils, 0);
    const series = (await call('GET', '/api/reports-x/series')).body;
    assert.equal(series.points.length, 1);
    assert.equal(series.points[0].invoices, 2);
    assert.equal(series.points[0].purchases_fils > 0, true);
  } finally { await close(); }
});

test('ملخص حركات الصندوق: أعمدة طرق الدفع ورصيد الصندوق', async () => {
  const { call, sell, close } = await start();
  try {
    await sell();
    await sell({ payments: [{ method: 'card', amount_fils: 3480 }] });
    await sell({ payments: [{ method: 'credit', amount_fils: 3480 }], party_name: 'أحمد' });
    const s = (await call('GET', '/api/cash-summary?shift=1')).body;
    const row = (k) => s.rows.find((r) => r.key === k).values;
    assert.equal(row('sales').cash, 3480);
    assert.equal(row('sales').card, 3480);
    assert.equal(row('sales').credit, 3480);
    const bought = row('purchases').credit;
    assert.ok(bought >= 40000);
    assert.equal(s.balance.cash, s.opening_fils + 3480);
    assert.equal(s.balance.credit, 3480 - bought);
  } finally { await close(); }
});

test('البحث السريع وكشف حركة المادة', async () => {
  const { call, item, sell, close } = await start();
  try {
    const s1 = (await sell({ payments: [{ method: 'credit', amount_fils: 3480 }], party_name: 'سعاد' })).body;
    assert.equal((await call('GET', '/api/quick-search?kind=item&field=code&q=6251')).body.rows[0].id, item.id);
    assert.equal((await call('GET', '/api/quick-search?kind=item&field=supplier&q=' + encodeURIComponent('مستودع'))).body.rows.length, 1);
    assert.equal((await call('GET', '/api/quick-search?kind=invoice&field=party&q=' + encodeURIComponent('سعاد'))).body.rows[0].id, s1.id);
    assert.equal((await call('GET', '/api/quick-search?kind=invoice&field=total&q=3.48')).body.rows.length, 1);
    assert.equal((await call('GET', `/api/quick-search?kind=invoice&field=date&q=${s1.doc_date}`)).body.rows.length, 1);
    const mv = (await call('GET', `/api/items/${item.id}/movements`)).body;
    assert.equal(mv.rows.length, 2);
    assert.equal(mv.rows[0].type, 'sale');
    assert.equal(mv.rows[0].balance_text, mv.stock_text);
    assert.equal(mv.rows[1].balance_text, '20');
    assert.equal((await call('GET', `/api/items/${item.id}/movements?party=${encodeURIComponent('سعاد')}`)).body.rows.length, 1);
    assert.equal((await call('GET', `/api/items/${item.id}/movements?from=2099-01-01`)).body.rows.length, 0);
  } finally { await close(); }
});

test('تعريف الحسابات: القائمة السوداء وكلمة سر الحساب عند البيع بالذمم', async () => {
  const { call, sell, close } = await start();
  try {
    const p = (await call('POST', '/api/parties', { name: 'خالد', name_en: 'KHALED', kind: 'customer', opening_debit_fils: 5000, password: '1234', is_vip: true })).body;
    assert.equal(p.has_password, true);
    assert.ok(!('pass_hash' in p));
    assert.equal((await call('POST', '/api/parties', { name: 'خالد', kind: 'customer' })).status, 400);
    const credit = { payments: [{ method: 'credit', amount_fils: 3480 }], party_name: 'خالد' };
    const no = await sell(credit);
    assert.equal(no.status, 400);
    assert.equal(no.body.field, 'account_password');
    assert.equal((await sell({ ...credit, account_password: '1234' })).status, 200);
    await call('PUT', `/api/parties/${p.id}`, { ...p, is_blacklisted: true });
    assert.equal((await sell({ ...credit, account_password: '1234' })).status, 400);
    const rec = (await call('GET', '/api/accounts/receivables')).body;
    assert.ok(JSON.stringify(rec).includes('خالد'));
    assert.equal((await call('DELETE', `/api/parties/${p.id}`)).status, 400); // له مستند
  } finally { await close(); }
});

test('كل مستخدم يرى مبيعاته هو في يوم العمل، والمدير يرى المجموع وتفصيل كل مستخدم', async () => {
  const { call, sell, close } = await start();
  try {
    const old = (await sell()).body;
    const cookieOf = (r) => r.headers.get('set-cookie').split(';')[0];
    const admin = cookieOf(await call('POST', '/api/setup', { username: 'admin', name: 'مدير', password: 'secret12' }));
    await call('POST', '/api/users', { username: 'ph1', name: 'صيدلاني', password: 'secret12', role: 'pharmacist' }, admin);
    const ph = cookieOf(await call('POST', '/api/login', { username: 'ph1', password: 'secret12' }));
    // إغلاق الوردية الأولى
    await new Promise((r) => setTimeout(r, 1100));
    assert.equal((await call('POST', '/api/cash/close', { counted_fils: 200000 }, admin)).status, 200);
    await new Promise((r) => setTimeout(r, 1100));
    const mine = (await sell({}, ph)).body;
    const list = (await call('GET', '/api/documents?type=sale', null, ph)).body;
    assert.deepEqual(list.rows.map((r) => r.id), [mine.id]);
    assert.equal((await call('GET', '/api/documents?type=sale', null, admin)).body.rows.length, 2);
    // للمرتجع: يصل لفاتورة قديمة برقمها الكامل فقط
    assert.equal((await call('GET', `/api/documents?type=sale&q=${old.number}`, null, ph)).body.rows.length, 1);
    assert.equal((await call('GET', '/api/sales/today', null, ph)).body.count, 1);
    const adminDay = (await call('GET', '/api/sales/today', null, admin)).body;
    assert.equal(adminDay.count, 2);
    assert.equal(adminDay.users.length, 2);
    assert.equal(adminDay.users.find((u) => u.user_name === 'صيدلاني').count, 1);
    const myDay = (await call('GET', '/api/sales/today', null, ph)).body;
    assert.equal(myDay.mine, true);
    assert.equal(myDay.users, undefined);
    assert.equal(myDay.total_fils, mine.total_fils);
    // مستخدم ثانٍ لا يرى مبيعات الأول، وملخص صندوقه له وحده.
    await call('POST', '/api/users', { username: 'ph2', name: 'صيدلاني ثانٍ', password: 'secret12', role: 'pharmacist' }, admin);
    const ph2 = cookieOf(await call('POST', '/api/login', { username: 'ph2', password: 'secret12' }));
    assert.equal((await call('GET', '/api/sales/today', null, ph2)).body.count, 0);
    assert.equal((await call('GET', '/api/documents?type=sale', null, ph2)).body.rows.length, 0);
    const sumOf = (s) => s.rows.find((r) => r.key === 'sales').values.cash;
    assert.equal(sumOf((await call('GET', '/api/cash-summary?shift=1', null, ph2)).body), 0);
    assert.equal(sumOf((await call('GET', '/api/cash-summary?shift=1', null, ph)).body), mine.total_fils);
    assert.equal(sumOf((await call('GET', '/api/cash-summary?shift=1', null, admin)).body), mine.total_fils + old.total_fils);
    // تقرير الورديات للمدير فقط
    assert.equal((await call('GET', '/api/reports-x/shifts', null, ph)).status, 403);
    const sh = (await call('GET', '/api/reports-x/shifts', null, admin)).body;
    assert.equal(sh.totals.morning_fils + sh.totals.evening_fils, mine.total_fils + old.total_fils);
    assert.equal((await call('GET', '/api/cash/drawer', null, ph)).body.closes.length, 0);
    assert.equal((await call('GET', '/api/cash-summary?from=2000-01-01&to=2099-01-01', null, ph)).body.mode, 'shift');
    assert.equal((await call('GET', '/api/reports-x/profit-loss', null, ph)).status, 403);
    assert.equal((await call('GET', '/api/quick-search?kind=invoice&field=number&q=SAL', null, ph)).body.rows.length, 1);
  } finally { await close(); }
});

test('استعلامات الشاشات الجديدة تُترجم إلى PostgreSQL بلا أخطاء', async () => {
  const db = openDb(':memory:');
  const seen = [];
  const real = db.prepare.bind(db);
  db.prepare = (sql) => { seen.push(sql); return real(sql); };
  const { server } = createApp(db, { env: {} });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    for (const p of ['/api/reports-x/profit-loss?user=a&party=b&method=cash', '/api/reports-x/series?group=month', '/api/cash-summary?shift=1', '/api/cash-summary?from=2026-01-01&to=2026-12-31',
      '/api/quick-search?kind=item&field=code&q=1', '/api/quick-search?kind=invoice&field=party&q=a', '/api/parties?q=a', '/api/dashboard?from=2026-01-01&to=2026-12-31&top=500', '/api/documents?user=a&party=b&pay=cash']) {
      assert.equal((await fetch(base + p)).status, 200, p);
    }
    for (const sql of seen) {
      let text = sql;
      try { text = translateSql(sql, []).text; } catch (e) { if (!/Missing SQL parameter/.test(e.message)) throw e; }
      assert.ok(!/\bAS [a-z]+[A-Z]\w*/.test(sql.replace(/'[^']*'/g, '')), `alias بأحرف كبيرة لا يعمل على PostgreSQL: ${sql.slice(0, 80)}`);
      assert.ok(!/strftime|group_concat|ifnull\(/i.test(text), sql.slice(0, 80));
    }
  } finally { await new Promise((r) => server.close(r)); }
});

test('المساعد الذكي يظهر للصيدلاني بلا أرباح ولا مجاميع ورديات، وكشف الفواتير يعطي مجموع الفلتر', async () => {
  const { call, sell, close } = await start();
  try {
    await sell();
    await sell({ payments: [{ method: 'credit', amount_fils: 3480 }], party_name: 'سعاد' });
    const cookieOf = (r) => r.headers.get('set-cookie').split(';')[0];
    const admin = cookieOf(await call('POST', '/api/setup', { username: 'admin', name: 'مدير', password: 'secret12' }));
    await call('POST', '/api/users', { username: 'ph1', name: 'صيدلاني', password: 'secret12', role: 'cashier', permissions: ['sales', 'ai'] }, admin);
    const ph = cookieOf(await call('POST', '/api/login', { username: 'ph1', password: 'secret12' }));
    const full = (await call('GET', '/api/dashboard', null, admin)).body;
    assert.ok(full.today.profit_fils !== undefined && full.stock.cost_fils !== undefined);
    const limited = await call('GET', '/api/dashboard', null, ph);
    assert.equal(limited.status, 200);
    const text = JSON.stringify(limited.body);
    assert.ok(!/profit_fils|cost_fils|cost_value_fils/.test(text), 'لا ربح ولا كلفة');
    assert.equal(limited.body.today, null);
    assert.ok(Array.isArray(limited.body.near_expiry) && Array.isArray(limited.body.shortages));
    assert.equal((await call('GET', '/api/reports', null, ph)).status, 403);
    // مجموع الفلتر حسب النوع
    const list = (await call('GET', '/api/documents?type=sale,purchase', null, admin)).body;
    assert.deepEqual(list.by_type.map((t) => [t.type, t.count]), [['purchase', 1], ['sale', 2]]);
    const one = (await call('GET', `/api/documents?type=sale&party=${encodeURIComponent('سعاد')}`, null, admin)).body;
    assert.deepEqual(one.by_type.map((t) => [t.count, t.total_fils]), [[1, 3480]]);
  } finally { await close(); }
});

test('بيع على حساب شركة تأمين: خصم 6%، تحمّل المريض بطريقته، والباقي ذمم على الشركة', async () => {
  const { call, db, item, lot, close } = await start();
  try {
    const company = (await call('POST', '/api/insurance/companies', { name: 'نات هلث للتأمين' })).body;
    assert.deepEqual((await call('GET', '/api/insurance/sale-settings')).body, { discount_pct: 6, shares: [0, 15, 20, 25, 30, 35, 40] });
    // فاتورة 10 علب × 3.480 = 34.800، تحمّل 20% فيزا
    const sale = await call('POST', '/api/sales', { lines: [{ item_id: item.id, lot_id: lot.id, qty: '10' }],
      insurance_sale: { company_id: company.id, patient_name: 'خالد العوده', share_pct: 20, share_method: 'card' } });
    assert.equal(sale.status, 200, JSON.stringify(sale.body));
    const doc = db.prepare('SELECT * FROM documents WHERE id = ?').get(sale.body.id);
    const discount = Math.round(34800 * 0.06);
    assert.equal(doc.invoice_discount_fils, discount);
    assert.equal(doc.total_fils, 34800 - discount);
    assert.equal(doc.party_name, 'نات هلث للتأمين');
    assert.equal(doc.insurance_company_id, company.id);
    assert.match(doc.notes, /خالد العوده/);
    const pays = Object.fromEntries(db.prepare('SELECT method, amount_fils FROM document_payments WHERE document_id = ?').all(doc.id).map((p) => [p.method, p.amount_fils]));
    assert.deepEqual(pays, { card: 6960, credit: 34800 - discount - 6960 });
    // ذمة الشركة في شاشة التأمين والذمم، وتحمّل المريض في ملخص الصندوق تحت البطاقة
    assert.equal((await call('GET', '/api/insurance/companies')).body[0].balance_fils, pays.credit);
    const sum = (await call('GET', '/api/cash-summary?shift=1')).body;
    const sales = sum.rows.find((r) => r.key === 'sales').values;
    assert.equal(sales.card, 6960);
    assert.equal(sales.credit, pays.credit);
    // تحمّل 0%: كل المبلغ بعد الخصم على الشركة
    const zero = (await call('POST', '/api/sales', { lines: [{ item_id: item.id, lot_id: lot.id, qty: '1' }], insurance_sale: { company_id: company.id, patient_name: 'س', share_pct: 0 } })).body;
    assert.deepEqual(db.prepare('SELECT method, amount_fils FROM document_payments WHERE document_id = ?').all(zero.id).map((p) => [p.method, p.amount_fils]), [['credit', 3480 - Math.round(3480 * 0.06)]]);
    assert.equal((await call('POST', '/api/sales', { lines: [{ item_id: item.id, lot_id: lot.id, qty: '1' }], insurance_sale: { company_id: 999, share_pct: 0 } })).status, 400);
    // مبلغ فعلي أخذه الصيدلاني من المريض بدل النسبة: الباقي ذمم على الشركة.
    const byAmount = (await call('POST', '/api/sales', { lines: [{ item_id: item.id, lot_id: lot.id, qty: '1' }], insurance_sale: { company_id: company.id, patient_name: 'ص', share_pct: 20, share_amount_fils: 1000, share_method: 'cash' } })).body;
    const paid = Object.fromEntries(db.prepare('SELECT method, amount_fils FROM document_payments WHERE document_id = ?').all(byAmount.id).map((p) => [p.method, p.amount_fils]));
    assert.equal(paid.cash, 1000);
    assert.equal(paid.credit, byAmount.total_fils - 1000);
    assert.match(db.prepare('SELECT notes FROM documents WHERE id = ?').get(byAmount.id).notes, /تحمّل المريض مبلغ 1\.000/);
    assert.equal((await call('POST', '/api/sales', { lines: [{ item_id: item.id, lot_id: lot.id, qty: '1' }], insurance_sale: { company_id: company.id, share_amount_fils: -5 } })).status, 400);
    // خصم سالب على الفاتورة = زيادة: المجموع يرتفع بقيمته.
    const plain = (await call('POST', '/api/sales', { lines: [{ item_id: item.id, lot_id: lot.id, qty: '1' }] })).body;
    const more = (await call('POST', '/api/sales', { lines: [{ item_id: item.id, lot_id: lot.id, qty: '1' }], discount: { type: 'amount', value: -1000 } })).body;
    assert.equal(more.total_fils, plain.total_fils + 1000);
    assert.equal(db.prepare('SELECT invoice_discount_fils FROM documents WHERE id = ?').get(more.id).invoice_discount_fils, -1000);
    assert.equal(db.prepare('SELECT SUM(total_fils) AS n FROM document_lines WHERE document_id = ?').get(more.id).n, more.total_fils);
  } finally { await close(); }
});

test('الصيدلاني يحذف فاتورة مبيعات ولا يحذف فاتورة مشتريات', async () => {
  const { call, db, sell, close } = await start();
  try {
    const cookieOf = (r) => r.headers.get('set-cookie').split(';')[0];
    const admin = cookieOf(await call('POST', '/api/setup', { username: 'admin', name: 'مدير', password: 'secret12' }));
    await call('POST', '/api/users', { username: 'ph1', name: 'صيدلاني', password: 'secret12', role: 'pharmacist' }, admin);
    await call('POST', '/api/users', { username: 'cash1', name: 'كاشير', password: 'secret12', role: 'cashier' }, admin);
    const ph = cookieOf(await call('POST', '/api/login', { username: 'ph1', password: 'secret12' }));
    const cashier = cookieOf(await call('POST', '/api/login', { username: 'cash1', password: 'secret12' }));
    const s1 = (await sell({}, ph)).body;
    const purchase = db.prepare("SELECT id FROM documents WHERE type = 'purchase'").get().id;
    assert.equal((await call('DELETE', `/api/documents/${s1.id}`, null, cashier)).status, 403);
    assert.equal((await call('DELETE', `/api/documents/${purchase}`, null, ph)).status, 403);
    assert.equal((await call('DELETE', `/api/documents/${s1.id}`, null, ph)).status, 200);
  } finally { await close(); }
});

test('شركات التأمين: الإضافة والتعديل والحذف للمدير فقط، والحذف يُرفض إن كانت عليها فواتير', async () => {
  const { call: raw, db, close } = await start();
  const call = async (m, p, body, cookie) => { const r = await raw(m, p, body, cookie); return { ...r, cookie: r.headers.get('set-cookie') }; };
  try {
    const a = await call('POST', '/api/setup', { username: 'admin', name: 'المدير', password: 'secret12' });
    const admin = a.cookie.split(';')[0];
    await call('POST', '/api/users', { username: 'cash2', name: 'صيدلاني', password: 'secret12', role: 'pharmacist' }, admin);
    const ph = (await call('POST', '/api/login', { username: 'cash2', password: 'secret12' })).cookie.split(';')[0];
    assert.equal((await call('POST', '/api/insurance/companies', { name: 'شركة أ' }, ph)).status, 403);
    const c = (await call('POST', '/api/insurance/companies', { name: 'شركة أ' }, admin)).body;
    assert.equal((await call('PUT', `/api/insurance/companies/${c.id}`, { ...c, name: 'شركة ب' }, ph)).status, 403);
    assert.equal((await call('DELETE', `/api/insurance/companies/${c.id}`, null, ph)).status, 403);
    db.prepare("INSERT INTO account_openings (kind, party_name, amount_fils, as_of) VALUES ('customer', 'شركة أ', 5000, '2026-01-01')").run();
    const renamed = (await call('PUT', `/api/insurance/companies/${c.id}`, { ...c, name: 'شركة ب' }, admin)).body;
    assert.equal(renamed.name, 'شركة ب');
    assert.equal(renamed.balance_fils, 5000);
    assert.equal((await call('DELETE', `/api/insurance/companies/${c.id}`, null, admin)).status, 400);
    db.prepare("DELETE FROM account_openings WHERE party_name = 'شركة ب'").run();
    assert.equal((await call('DELETE', `/api/insurance/companies/${c.id}`, null, admin)).status, 200);
    assert.equal((await call('GET', '/api/insurance/companies', null, admin)).body.length, 0);
  } finally { close(); }
});

test('يوم العمل يبدأ 7 صباحاً: الصباحية حتى 4 م، والمسائية حتى ما بعد منتصف الليل تُحسب على اليوم نفسه', async () => {
  const { businessDay, shiftOfDoc } = await import('../server/shift.js');
  const db = openDb(':memory:');
  const at = (local) => Date.parse(`${local}:00Z`) - 180 * 60000; // توقيت الأردن +3
  assert.deepEqual(businessDay(db, at('2026-12-05T08:00')), { date: '2026-12-05', from: '2026-12-05 04:00:00', to: '2026-12-06 04:00:00', shift: 'morning' });
  assert.equal(businessDay(db, at('2026-12-05T16:00')).shift, 'evening');
  assert.equal(businessDay(db, at('2026-12-06T00:30')).date, '2026-12-05');
  assert.equal(businessDay(db, at('2026-12-06T00:30')).shift, 'evening');
  assert.equal(businessDay(db, at('2026-12-06T07:00')).date, '2026-12-06');
  assert.deepEqual(shiftOfDoc(db, { legacy: 0, created_at: '2026-12-05 21:40:00', doc_date: '2026-12-05' }), { date: '2026-12-05', shift: 'evening' }); // 00:40 محلي
  assert.deepEqual(shiftOfDoc(db, { legacy: 0, created_at: '2026-12-05 06:00:00', doc_date: '2026-12-05' }), { date: '2026-12-05', shift: 'morning' });
  assert.deepEqual(shiftOfDoc(db, { legacy: 1, doc_date: '2026-12-04', doc_time: '06:51:20 م' }), { date: '2026-12-04', shift: 'evening' });
  assert.deepEqual(shiftOfDoc(db, { legacy: 1, doc_date: '2026-12-04', doc_time: '12:10:00 ص' }), { date: '2026-12-03', shift: 'evening' });
  assert.deepEqual(shiftOfDoc(db, { legacy: 1, doc_date: '2026-12-04', doc_time: '09:15:00 ص' }), { date: '2026-12-04', shift: 'morning' });
});

test('تعديل سعر المادة في فاتورة البيع: بالصلاحية، أقل أو أكثر، وبطاقة المادة لا تتغير', async () => {
  const { call, sell, db, close } = await start();
  try {
    const cookieOf = (r) => r.headers.get('set-cookie').split(';')[0];
    const admin = cookieOf(await call('POST', '/api/setup', { username: 'admin', name: 'مدير', password: 'secret12' }));
    await call('POST', '/api/users', { username: 'ph1', name: 'صيدلاني', password: 'secret12', role: 'pharmacist' }, admin);
    await call('POST', '/api/users', { username: 'cash1', name: 'كاشير', password: 'secret12', role: 'cashier' }, admin);
    const ph = cookieOf(await call('POST', '/api/login', { username: 'ph1', password: 'secret12' }));
    const cashier = cookieOf(await call('POST', '/api/login', { username: 'cash1', password: 'secret12' }));
    const normal = (await sell({}, ph)).body;
    const line = db.prepare('SELECT item_id, lot_id, price_fils FROM document_lines WHERE document_id = ?').get(normal.id);
    const sale = (price, cookie) => call('POST', '/api/sales', { lines: [{ item_id: line.item_id, lot_id: line.lot_id, qty: '1', price_fils: price }] }, cookie);
    const up = await sale(line.price_fils + 500, ph);
    assert.equal(up.status, 200);
    assert.equal(up.body.total_fils, normal.total_fils + 500);
    const down = await sale(line.price_fils - 1000, ph);
    assert.equal(down.body.total_fils, normal.total_fils - 1000);
    assert.equal(db.prepare('SELECT price_fils FROM document_lines WHERE document_id = ?').get(down.body.id).price_fils, line.price_fils - 1000);
    assert.equal((await sale(line.price_fils - 1000, cashier)).status, 403);
    assert.equal((await sale(line.price_fils, cashier)).status, 200);
    assert.equal((await sale(0, ph)).status, 400);
    assert.equal(db.prepare('SELECT sale_fils FROM lots WHERE id = ?').get(line.lot_id).sale_fils, line.price_fils);
  } finally { await close(); }
});

test('العمولات: قريب الانتهاء ومادة ومورد وحساب، النسبة الأعلى مرة واحدة، لكل مستخدم، وللمدير فقط', async () => {
  const { call, sell, db, close } = await start();
  try {
    const cookieOf = (r) => r.headers.get('set-cookie').split(';')[0];
    const admin = cookieOf(await call('POST', '/api/setup', { username: 'admin', name: 'مدير', password: 'secret12' }));
    await call('POST', '/api/users', { username: 'ph1', name: 'صيدلاني', password: 'secret12', role: 'pharmacist' }, admin);
    const ph = cookieOf(await call('POST', '/api/login', { username: 'ph1', password: 'secret12' }));
    const first = (await sell({}, ph)).body;
    const line = db.prepare('SELECT item_id, lot_id, total_fils FROM document_lines WHERE document_id = ?').get(first.id);
    const report = async (cookie = admin) => (await call('GET', '/api/commission/report', null, cookie));
    assert.equal((await report(ph)).status, 403);
    assert.equal((await report()).body.total_fils, 0);
    // قريب الانتهاء: التشغيلة تنتهي خلال 60 يوماً والقاعدة 90 يوماً بنسبة 5%.
    const soon = new Date(Date.now() + 60 * 86400000).toISOString().slice(0, 10);
    db.prepare('UPDATE lots SET expiry = ? WHERE id = ?').run(soon, line.lot_id);
    assert.equal((await call('PUT', '/api/commission/rules', { rules: [{ kind: 'near', days: 90, pct: 5 }] }, ph)).status, 403);
    assert.equal((await call('PUT', '/api/commission/rules', { rules: [{ kind: 'near', days: 90, pct: 5 }] }, admin)).status, 200);
    const s2 = (await sell({}, ph)).body;
    let r = (await report()).body;
    assert.equal(r.total_fils, Math.round(s2.total_fils * 0.05));
    assert.equal(r.users[0].user_name, 'صيدلاني');
    assert.equal(r.users[0].near_fils, r.total_fils);
    // عمولة المادة 8% أعلى من قريب الانتهاء: تُحسب هي وحدها، وعلى كل مبيعات المادة.
    assert.equal((await call('PUT', `/api/commission/items/${line.item_id}`, { pct: 8 }, admin)).status, 200);
    r = (await report()).body;
    assert.equal(r.total_fils, Math.round(first.total_fils * 0.08) + Math.round(s2.total_fils * 0.08));
    assert.equal(r.users[0].item_fils, r.total_fils);
    // شريط البيع: عمولة المستخدم لنفسه، وللمدير المجموع وعمولة كل مستخدم.
    const mine = (await call('GET', '/api/sales/today', null, ph)).body;
    assert.equal(mine.commission_fils, r.total_fils);
    const all = (await call('GET', '/api/sales/today', null, admin)).body;
    assert.equal(all.users.find((u) => u.user_name === 'صيدلاني').commission_fils, r.total_fils);
    // إلغاء عمولة المادة يعيد قريب الانتهاء، وإلغاء نسبته يصفّر العمولة.
    await call('PUT', `/api/commission/items/${line.item_id}`, { pct: 0 }, admin);
    assert.equal((await report()).body.total_fils, Math.round(s2.total_fils * 0.05));
    await call('PUT', '/api/commission/rules', { rules: [{ kind: 'near', days: 90, pct: 0 }, { kind: 'supplier', supplier_id: 1, pct: 3 }] }, admin);
    db.prepare('UPDATE items SET supplier_id = 1 WHERE id = ?').run(line.item_id);
    r = (await report()).body;
    assert.equal(r.users[0].supplier_fils, Math.round(first.total_fils * 0.03) + Math.round(s2.total_fils * 0.03));
    const rules = (await call('GET', '/api/commission/rules', null, admin)).body;
    assert.deepEqual(rules.rules.map((x) => x.kind).sort(), ['near', 'supplier']);
    assert.equal((await call('PUT', '/api/commission/rules', { rules: [{ kind: 'near', days: 90, pct: 500 }] }, admin)).status, 400);
  } finally { await close(); }
});
