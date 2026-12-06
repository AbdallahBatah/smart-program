import test from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../server/db.js';
import { createApp } from '../server/index.js';
import { callGemini } from '../server/ai.js';

// نموذج وهمي: يعيد الردود المجهزة بالترتيب ويسجل ما أُرسل إليه.
function fakeModel(replies) {
  const sent = [];
  const fetchImpl = async (url, init) => {
    sent.push({ url, headers: init.headers, body: JSON.parse(init.body) });
    const reply = replies.shift();
    return { ok: true, status: 200, json: async () => reply };
  };
  return { sent, fetchImpl };
}
const say = (text) => ({ candidates: [{ content: { role: 'model', parts: [{ text }] }, finishReason: 'STOP' }] });

async function start(replies = [], env = { GEMINI_API_KEY: 'test-key' }) {
  const db = openDb(':memory:');
  const model = fakeModel(replies);
  const { server } = createApp(db, { fetchImpl: model.fetchImpl, env });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  const call = async (method, path, body) => {
    const res = await fetch(base + path, { method, headers: body ? { 'Content-Type': 'application/json' } : undefined, body: body ? JSON.stringify(body) : undefined });
    return { status: res.status, body: await res.json() };
  };
  await call('POST', '/api/suppliers', { name: 'مستودع ادوية الشهرة' });
  const mk = async (name, expiry) => {
    const item = (await call('POST', '/api/items', { name, supplier_id: 1, tax_id: 2, cost_fils: 2000, sale_fils: 3000, strips_per_box: 1, pills_per_strip: 1 })).body;
    await call('POST', '/api/purchases', { type: 'purchase', supplier_id: 1, ref_no: name, lines: [{ item_id: item.id, qty: '10', cost_fils: 2000, sale_fils: 3000, expiry }] });
    return item;
  };
  const soon = new Date(Date.now() + 30 * 86400000).toISOString().slice(0, 10);
  const a = await mk('WARFARIN 5MG', soon);
  const b = await mk('ASPIRIN 100MG', '2099-01-01');
  return { db, call, model, a, b, soon, close: () => new Promise((r) => server.close(r)) };
}

test('لوحة المؤشرات: مبيعات اليوم والربح وقريب الانتهاء بلا ذكاء اصطناعي', async () => {
  const { call, db, a, soon, close } = await start([], {});
  const lot = db.prepare('SELECT id FROM lots WHERE item_id = ?').get(a.id);
  await call('POST', '/api/sales', { lines: [{ item_id: a.id, lot_id: lot.id, qty: '2' }] });
  const d = (await call('GET', '/api/dashboard')).body;
  assert.equal(d.ai_enabled, false);
  assert.equal(d.today.invoices, 1);
  assert.equal(d.today.total_fils, 6000);
  assert.equal(d.today.profit_fils, 6000 - d.today.tax_fils - d.today.cost_fils);
  // الربح مع الضريبة = المبيعات شاملة الضريبة − الكلفة، وطرق الدفع كلها مجموعة.
  assert.equal(d.today.profit_with_tax_fils, 6000 - d.today.cost_fils);
  assert.equal(d.today.methods.reduce((n, m) => n + m.amount_fils, 0), d.today.total_fils);
  assert.equal(d.near_expiry.length, 1);
  assert.equal(d.near_expiry[0].expiry, soon);
  assert.equal(d.near_expiry[0].boxes, 8);
  assert.equal(d.top_items[0].name, 'WARFARIN 5MG');
  await close();
});

test('بلا مفتاح: خصائص الذكاء تعيد رسالة واضحة', async () => {
  const { call, a, b, close } = await start([], {});
  const r = await call('POST', '/api/ai/interactions', { item_ids: [a.id, b.id] });
  assert.equal(r.status, 503);
  assert.match(r.body.error, /GEMINI_API_KEY/);
  await close();
});

test('Gemini: يوضح عند بلوغ حد الاستخدام أو الحصة', async () => {
  await assert.rejects(
    callGemini({ system: 'test', messages: [{ role: 'user', content: 'test' }] }, {
      env: { GEMINI_API_KEY: 'test-key' },
      fetchImpl: async () => ({ ok: false, status: 429, json: async () => ({ error: { status: 'RESOURCE_EXHAUSTED' } }) }),
    }),
    /حد الاستخدام أو الحصة/,
  );
});

test('فحص التعارض: يرسل أسماء المواد فقط ويعيد النتيجة', async () => {
  const { call, model, a, b, close } = await start([
    say('```json\n{"interactions":[{"a":"WARFARIN","b":"ASPIRIN","severity":"high","effect":"نزف","advice":"راجع الطبيب"}],"summary":"تعارض مهم"}\n```'),
  ]);
  const r = await call('POST', '/api/ai/interactions', { item_ids: [a.id, b.id] });
  assert.equal(r.status, 200);
  assert.equal(r.body.interactions[0].severity, 'high');
  assert.match(model.sent[0].body.contents[0].parts[0].text, /WARFARIN 5MG/);
  assert.match(model.sent[0].url, /gemini-4-neon:generateContent$/);
  assert.equal(model.sent[0].headers['x-goog-api-key'], 'test-key');
  assert.equal((await call('POST', '/api/ai/interactions', { item_ids: [a.id] })).status, 400);
  await close();
});

test('اسأل المساعد: النموذج يطلب أداة فيحصل على أرقام البرنامج', async () => {
  const { call, model, close } = await start([
    { candidates: [{ content: { role: 'model', parts: [{ functionCall: { name: 'near_expiry', args: { days: 60 } }, thoughtSignature: 'test-signature' }] }, finishReason: 'STOP' }] },
    say('عندك مادة واحدة تنتهي قريباً.'),
  ]);
  const r = await call('POST', '/api/ai/ask', { question: 'شو المواد اللي قربت تنتهي؟' });
  assert.equal(r.body.answer, 'عندك مادة واحدة تنتهي قريباً.');
  assert.ok(model.sent[0].body.tools[0].functionDeclarations.length > 0);
  const result = model.sent[1].body.contents.at(-1).parts[0].functionResponse.response;
  assert.equal(result[0].name, 'WARFARIN 5MG');
  assert.equal(result[0].cost_value_jod, 20);
  assert.equal(model.sent[1].body.contents.at(-2).parts[0].thoughtSignature, 'test-signature');
  await close();
});

test('الإرشاد حسب الحالة: يقترح من المتوفر في المخزون', async () => {
  const { call, close } = await start([say('{"assessment":"ألم خفيف","ask":[],"advice":["راحة"],"red_flags":[],"ingredients":[{"name":"Aspirin","why":"مسكن"},{"name":"Ibuprofen","why":"مسكن"}]}')]);
  const r = (await call('POST', '/api/ai/counsel', { question: 'صداع خفيف' })).body;
  assert.equal(r.ingredients[0].available[0].name, 'ASPIRIN 100MG');
  assert.equal(r.ingredients[1].available.length, 0);
  await close();
});

test('قراءة فاتورة المورد: تطابق المورد والمواد مع المعرَّف', async () => {
  const { call, model, a, close } = await start([
    say('{"supplier":"مستودع ادوية الشهرة","ref_no":"7781","date":"2026-12-01","total":40,"lines":[{"name":"WARFARIN 5MG TAB","qty":20,"bonus":2,"cost":2,"discount_pct":0,"expiry":"2028-06-01"},{"name":"UNKNOWN CREAM","qty":1,"cost":5}]}'),
  ]);
  const r = await call('POST', '/api/ai/read-invoice', { media_type: 'image/jpeg', image_base64: 'AAAA' });
  assert.equal(r.status, 200);
  assert.equal(r.body.supplier.id, 1);
  assert.equal(r.body.ref_no, '7781');
  assert.equal(r.body.lines[0].matches[0].id, a.id);
  assert.equal(r.body.lines[0].bonus, 2);
  assert.equal(r.body.lines[1].matches.length, 0);
  assert.deepEqual(model.sent[0].body.contents[0].parts[0].inlineData, { mimeType: 'image/jpeg', data: 'AAAA' });
  assert.equal((await call('POST', '/api/ai/read-invoice', { media_type: 'application/pdf', image_base64: 'AAAA' })).status, 400);
  await close();
});

test('كلمة المرور: بلا ترويسة يُرفض الطلب، وبالصحيحة يُقبل', async () => {
  const { server } = createApp(openDb(':memory:'), { env: { APP_PASSWORD: 'سر123' } });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  assert.equal((await fetch(`${base}/api/lookups`)).status, 401);
  assert.equal((await fetch(`${base}/`)).status, 401);
  const auth = (p) => ({ headers: { Authorization: `Basic ${Buffer.from(`user:${p}`).toString('base64')}` } });
  assert.equal((await fetch(`${base}/api/lookups`, auth('خطأ'))).status, 401);
  assert.equal((await fetch(`${base}/api/lookups`, auth('سر123'))).status, 200);
  await new Promise((r) => server.close(r));
});

test('التقارير: كل تقرير يعمل ويعيد أعمدة ومجاميع', async () => {
  const { call, db, a, close } = await start([], {});
  const lot = db.prepare('SELECT id FROM lots WHERE item_id = ?').get(a.id);
  await call('POST', '/api/sales', { lines: [{ item_id: a.id, lot_id: lot.id, qty: '2' }] });
  const list = (await call('GET', '/api/reports')).body;
  assert.ok(list.length >= 15);
  for (const r of list) {
    const res = await call('GET', `/api/reports/${r.key}?from=2020-01-01&to=2099-12-31&days=60`);
    assert.equal(res.status, 200, r.key);
    assert.ok(Array.isArray(res.body.rows), r.key);
  }
  const sales = (await call('GET', '/api/reports/item_sales?from=2020-01-01&to=2099-12-31')).body;
  assert.equal(sales.totals.total_fils, 6000);
  const near = (await call('GET', '/api/reports/near_expiry?days=60')).body;
  assert.equal(near.rows.length, 1);
  assert.equal((await call('GET', '/api/reports/nope')).status, 404);
  await close();
});

test('الجرد: يضبط الرصيد ويسجل الفرق، وسنده لا يُحذف', async () => {
  const { call, db, a, close } = await start([], {});
  const lots = (await call('GET', `/api/stocktake/lots?item_id=${a.id}`)).body;
  assert.equal(lots[0].qty_base, 10);
  const doc = await call('POST', '/api/stocktake', { lines: [{ lot_id: lots[0].lot_id, counted: '7' }] });
  assert.equal(doc.status, 200);
  assert.equal(doc.body.number, 'STK-000001');
  assert.equal(doc.body.lines[0].qty_base, -3);
  assert.equal(doc.body.total_fils, -6000);
  assert.equal(db.prepare('SELECT qty_base FROM lots WHERE id = ?').get(lots[0].lot_id).qty_base, 7);
  const mv = (await call('GET', `/api/items/${a.id}/movements`)).body;
  assert.equal(mv.rows[0].signed_base, -3);
  assert.equal((await call('DELETE', `/api/documents/${doc.body.id}`)).status, 400);
  assert.equal((await call('GET', '/api/stocktake/random?n=5')).body.length, 2);
  await close();
});

test('دمج مادة وتعديل الأسعار بالجملة', async () => {
  const { call, db, a, b, close } = await start([], {});
  const m = await call('POST', `/api/items/${a.id}/merge`, { into_id: b.id });
  assert.equal(m.status, 200);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM items').get().n, 1);
  assert.equal(db.prepare('SELECT SUM(qty_base) AS q FROM lots WHERE item_id = ?').get(b.id).q, 20);
  const preview = (await call('POST', '/api/items/bulk-price', { supplier_id: 1, pct: 10 })).body;
  assert.equal(preview.applied, false);
  assert.equal(preview.sample[0].new_fils, 3300);
  await call('POST', '/api/items/bulk-price', { supplier_id: 1, pct: 10, apply: true });
  assert.equal(db.prepare('SELECT sale_fils FROM items WHERE id = ?').get(b.id).sale_fils, 3300);
  assert.equal(db.prepare('SELECT MIN(sale_fils) AS s FROM lots').get().s, 3300);
  assert.equal((await call('POST', '/api/items/bulk-price', { pct: 10 })).status, 400);
  await close();
});

test('الصندوق: سندات القبض والصرف، الدرج، وإغلاق الوردية', async () => {
  const { call, db, a, close } = await start([], {});
  const lot = db.prepare('SELECT id FROM lots WHERE item_id = ?').get(a.id);
  await call('POST', '/api/sales', { lines: [{ item_id: a.id, lot_id: lot.id, qty: '2' }] }); // 6.000 نقداً
  assert.equal((await call('POST', '/api/cash/vouchers', { type: 'payment', kind: 'expense', amount_fils: 1500 })).status, 400);
  const pay = await call('POST', '/api/cash/vouchers', { type: 'payment', kind: 'expense', category_id: 1, amount_fils: 1500, notes: 'فاتورة' });
  assert.equal(pay.body.number, 'PAY-000001');
  const rcv = await call('POST', '/api/cash/vouchers', { type: 'receipt', kind: 'customer', party_name: 'أحمد', amount_fils: 4000 });
  assert.equal(rcv.body.number, 'RCV-000001');
  await call('POST', '/api/cash/vouchers', { type: 'payment', kind: 'supplier', supplier_id: 1, amount_fils: 9000, method: 'bank' }); // بنك: لا يمس الدرج
  let d = (await call('GET', '/api/cash/drawer')).body;
  // المشتريان النقديان في التهيئة (20.800 لكل منهما مع ضريبة 4%) يخرجان من الدرج أيضاً.
  assert.equal(d.expected_fils, 200000 + 6000 - 41600 + 4000 - 1500);
  const edited = await call('PUT', `/api/cash/vouchers/${pay.body.id}`, { kind: 'expense', category_id: 2, amount_fils: 2500 });
  assert.equal(edited.body.amount_fils, 2500);
  d = (await call('GET', '/api/cash/drawer')).body;
  const closeRes = await call('POST', '/api/cash/close', { counted_fils: d.expected_fils - 500, kept_fils: 100000, user_name: 'سارة' });
  assert.equal(closeRes.body.diff_fils, -500);
  d = (await call('GET', '/api/cash/drawer')).body;
  assert.equal(d.expected_fils, 100000);
  assert.equal((await call('DELETE', `/api/cash/vouchers/${rcv.body.id}`)).status, 200);
  const profit = (await call('GET', '/api/reports/profit?from=2020-01-01&to=2099-12-31')).body.rows;
  assert.equal(profit.find((r) => r.label === 'مجموع المصاريف').amount_fils, -2500);
  await close();
});

test('المستخدمون: إعداد المدير، الدخول، والصلاحيات', async () => {
  const db = openDb(':memory:');
  const { server } = createApp(db, { env: {} });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  const call = async (method, path, body, cookie) => {
    const res = await fetch(base + path, { method, headers: { ...(body ? { 'Content-Type': 'application/json' } : {}), ...(cookie ? { Cookie: cookie } : {}) }, body: body ? JSON.stringify(body) : undefined });
    return { status: res.status, body: await res.json(), cookie: (res.headers.get('set-cookie') || '').split(';')[0] };
  };
  try {
    assert.equal((await call('GET', '/api/me')).body.has_users, false);
    assert.equal((await call('GET', '/api/lookups')).status, 200); // وضع الإعداد: مفتوح
    const setup = await call('POST', '/api/setup', { username: 'admin', name: 'المدير', password: 'secret1' });
    assert.equal(setup.status, 200);
    const admin = setup.cookie;
    assert.equal((await call('POST', '/api/setup', { username: 'x12', name: 'x', password: 'secret1' })).status, 403);
    assert.equal((await call('GET', '/api/lookups')).status, 401); // بعد الإعداد: الدخول إلزامي
    assert.equal((await call('GET', '/api/lookups', null, admin)).status, 200);
    const made = await call('POST', '/api/users', { username: 'cash1', name: 'كاشير', password: 'secret2', role: 'cashier' }, admin);
    assert.deepEqual(made.body.permissions, ['sales', 'cash']);
    assert.equal((await call('POST', '/api/login', { username: 'cash1', password: 'wrong' })).status, 401);
    const login = await call('POST', '/api/login', { username: 'cash1', password: 'secret2' });
    const cashier = login.cookie;
    assert.equal((await call('GET', '/api/items', null, cashier)).status, 200);
    assert.equal((await call('GET', '/api/reports', null, cashier)).status, 403);
    assert.equal((await call('POST', '/api/suppliers', { name: 'م' }, cashier)).status, 403);
    assert.equal((await call('GET', '/api/users', null, cashier)).status, 403);
    // اسم المستخدم على السند يأتي من الدخول.
    const v = await call('POST', '/api/cash/vouchers', { type: 'receipt', kind: 'other', amount_fils: 1000, user_name: 'منتحل' }, cashier);
    assert.equal(v.status, 200);
    assert.equal(db.prepare('SELECT user_name FROM audit_log ORDER BY id DESC LIMIT 1').get().user_name, 'كاشير');
    assert.equal((await call('PUT', '/api/users/1', { name: 'المدير', role: 'cashier' }, admin)).status, 400); // آخر مدير
    await call('PUT', `/api/users/${made.body.id}`, { name: 'كاشير', role: 'cashier', is_active: false }, admin);
    assert.equal((await call('GET', '/api/items', null, cashier)).status, 401);
    await call('POST', '/api/logout', null, admin);
    assert.equal((await call('GET', '/api/lookups', null, admin)).status, 401);
  } finally {
    await new Promise((r) => server.close(r));
  }
});

test('الذمم والشيكات: رصيد المورد والعميل، كشف الحساب، ودورة الشيك', async () => {
  const { call, db, a, close } = await start([], {});
  try {
    await call('POST', '/api/purchases', { type: 'purchase', supplier_id: 1, ref_no: 'CR1', pay_mode: 'credit', lines: [{ item_id: a.id, qty: '5', cost_fils: 2000, sale_fils: 3000, expiry: '2099-01-01' }] }); // 10.400 آجل
    await call('PUT', '/api/accounts/opening', { kind: 'supplier', supplier_id: 1, amount_fils: 50000, as_of: '2026-01-01' });
    await call('POST', '/api/cash/vouchers', { type: 'payment', kind: 'supplier', supplier_id: 1, amount_fils: 20000 });
    const pay = (await call('GET', '/api/accounts/payables')).body;
    assert.equal(pay[0].balance_fils, 50000 + 10400 - 20000);
    const st = (await call('GET', '/api/accounts/statement?kind=supplier&supplier_id=1')).body;
    assert.equal(st.rows.length, 3);
    assert.equal(st.rows[0].label, 'رصيد افتتاحي');
    assert.equal(st.balance_fils, 40400);

    const lot = db.prepare('SELECT id FROM lots WHERE item_id = ? ORDER BY id LIMIT 1').get(a.id);
    await call('POST', '/api/sales', { lines: [{ item_id: a.id, lot_id: lot.id, qty: '2' }], party_name: 'أحمد', payments: [{ method: 'credit', amount_fils: 6000 }] });
    await call('POST', '/api/cash/vouchers', { type: 'receipt', kind: 'customer', party_name: 'أحمد', amount_fils: 2500 });
    const rec = (await call('GET', '/api/accounts/receivables')).body;
    assert.equal(rec[0].party_name, 'أحمد');
    assert.equal(rec[0].balance_fils, 3500);
    assert.equal((await call('GET', `/api/accounts/statement?kind=customer&party_name=${encodeURIComponent('أحمد')}`)).body.balance_fils, 3500);

    const ch = await call('POST', '/api/cheques', { direction: 'in', number: '1001', bank: 'العربي', amount_fils: 3500, due_date: '2027-01-15', party_name: 'أحمد' });
    assert.deepEqual(ch.body.next, ['deposited', 'endorsed', 'returned']);
    assert.equal((await call('POST', `/api/cheques/${ch.body.id}/status`, { status: 'collected' })).status, 400);
    await call('POST', `/api/cheques/${ch.body.id}/status`, { status: 'deposited' });
    const done = await call('POST', `/api/cheques/${ch.body.id}/status`, { status: 'collected' });
    assert.equal(done.body.status_label, 'محصَّل');
    assert.equal(done.body.history.length, 3);
    assert.equal((await call('DELETE', `/api/cheques/${ch.body.id}`)).status, 400);
    for (const key of ['payables', 'receivables', 'cheques', 'cheques_monthly']) assert.equal((await call('GET', `/api/reports/${key}?from=2020-01-01&to=2099-12-31`)).status, 200, key);
  } finally {
    await close();
  }
});

test('التأمين: بيع بتحمّل المريض، مطالبة، وتحصيل', async () => {
  const { call, db, a, close } = await start([], {});
  try {
    const co = (await call('POST', '/api/insurance/companies', { name: 'النسر العربي', copay_pct: 20 })).body;
    const cls = (await call('POST', `/api/insurance/companies/${co.id}/classes`, { name: 'أولى', copay_pct: 10, discount_pct: 5 })).body.classes.find((c) => c.name === 'أولى');
    const pt = (await call('POST', '/api/patients', { name: 'ليلى', phone: '0790000000', company_id: co.id, class_id: cls.id, card_no: 'K-77' })).body;
    assert.equal(pt.copay_pct, 10);
    const lot = db.prepare('SELECT id FROM lots WHERE item_id = ?').get(a.id);
    // فاتورة 6.000: المريض 10% = 0.600 والشركة 5.400
    const bad1 = await call('POST', '/api/sales', { lines: [{ item_id: a.id, lot_id: lot.id, qty: '2' }], payments: [{ method: 'cash', amount_fils: 600 }, { method: 'insurance', amount_fils: 5400 }] });
    assert.equal(bad1.status, 400);
    const sale = await call('POST', '/api/sales', { lines: [{ item_id: a.id, lot_id: lot.id, qty: '2' }], payments: [{ method: 'cash', amount_fils: 600 }, { method: 'insurance', amount_fils: 5400 }],
      insurance: { company_id: co.id, class_id: cls.id, patient_id: pt.id, approval_no: 'AP-1' } });
    assert.equal(sale.status, 200);
    const row = db.prepare('SELECT insurance_fils, patient_id, approval_no FROM documents WHERE id = ?').get(sale.body.id);
    assert.equal(row.insurance_fils, 5400);
    assert.equal(row.approval_no, 'AP-1');
    // حصة الشركة لا تدخل الدرج النقدي.
    assert.equal((await call('GET', '/api/cash/drawer')).body.cash_sales_fils, 600);
    const un = (await call('GET', `/api/insurance/unclaimed?company_id=${co.id}`)).body;
    assert.equal(un.total_fils, 5400 - 270);
    const claim = await call('POST', '/api/insurance/claims', { company_id: co.id, from: '2020-01-01', to: '2099-12-31' });
    assert.equal(claim.body.number, 'CLM-00001');
    assert.equal(claim.body.total_fils, 5130);
    assert.equal((await call('POST', '/api/insurance/claims', { company_id: co.id, from: '2020-01-01', to: '2099-12-31' })).status, 400);
    const upd = await call('PUT', `/api/insurance/claims/${claim.body.id}`, { collected_fils: 5000, rejected_fils: 130 });
    assert.equal(upd.body.status, 'closed');
    assert.equal((await call('DELETE', `/api/insurance/claims/${claim.body.id}`)).status, 400);
    assert.equal((await call('GET', `/api/patients/${pt.id}/history`)).body.invoices.length, 1);
    for (const key of ['insurance_sales', 'insurance_claims', 'top_patients']) assert.equal((await call('GET', `/api/reports/${key}?from=2020-01-01&to=2099-12-31`)).status, 200, key);
  } finally {
    await close();
  }
});

test('المحاسبة: الميزان متوازن، المخزون يطابق الرصيد الفعلي، والقوائم متسقة', async () => {
  const { call, db, a, b, close } = await start([], {});
  try {
    const lot = db.prepare('SELECT id FROM lots WHERE item_id = ?').get(a.id);
    const lotB = db.prepare('SELECT id FROM lots WHERE item_id = ?').get(b.id);
    await call('POST', '/api/sales', { lines: [{ item_id: a.id, lot_id: lot.id, qty: '2' }] });
    await call('POST', '/api/sales', { lines: [{ item_id: b.id, lot_id: lotB.id, qty: '1' }], party_name: 'أحمد', payments: [{ method: 'credit', amount_fils: 3000 }] });
    await call('POST', '/api/purchases', { type: 'purchase', supplier_id: 1, ref_no: 'CR9', pay_mode: 'credit', lines: [{ item_id: a.id, qty: '3', cost_fils: 2000, sale_fils: 3000, expiry: '2099-01-01' }] });
    await call('POST', '/api/cash/vouchers', { type: 'payment', kind: 'expense', category_id: 2, amount_fils: 5000 });
    await call('POST', '/api/cash/vouchers', { type: 'payment', kind: 'supplier', supplier_id: 1, amount_fils: 4000, method: 'bank' });
    await call('POST', '/api/cash/vouchers', { type: 'receipt', kind: 'customer', party_name: 'أحمد', amount_fils: 1000 });
    await call('PUT', '/api/accounts/opening', { kind: 'supplier', supplier_id: 1, amount_fils: 7000, as_of: '2026-01-01' });
    await call('POST', '/api/stocktake', { lines: [{ lot_id: lotB.id, counted: '8' }] });
    await call('POST', '/api/stock-vouchers', { type: 'dispose', reason: 'damaged', lines: [{ item_id: b.id, lot_id: lotB.id, qty: '1' }] });
    const bad1 = await call('POST', '/api/accounting/journal', { memo: 'x', lines: [{ account: '1102', debit_fils: 1000 }, { account: '3101', credit_fils: 900 }] });
    assert.equal(bad1.status, 400);
    const jv = await call('POST', '/api/accounting/journal', { memo: 'إيداع رأس مال', lines: [{ account: '1102', debit_fils: 50000 }, { account: '3101', credit_fils: 50000 }] });
    assert.equal(jv.body.number, 'JV-000001');

    const trial = (await call('GET', '/api/accounting/trial?from=2000-01-01&to=2099-12-31')).body;
    assert.equal(trial.totals.debit_fils, trial.totals.credit_fils);
    assert.equal(trial.totals.balance_fils, 0);
    const bal = (code) => trial.rows.find((r) => r.code === code)?.balance_fils || 0;
    const stock = db.prepare('SELECT SUM(qty_base * cost_fils) AS v FROM lots').get().v; // وحدة العلبة = 1 في بيانات الاختبار
    assert.equal(bal('1301'), stock);
    assert.equal(bal('2101'), -(7000 + 6240 - 4000));
    assert.equal(bal('1201'), 3000 - 1000);
    assert.equal(bal('5202'), 5000);
    assert.equal(bal('1102'), 50000 - 4000);

    const st = (await call('GET', '/api/accounting/statements?from=2000-01-01&to=2099-12-31')).body;
    assert.equal(st.balance.assets_fils, st.balance.liabilities_fils + st.balance.equity_fils);
    assert.equal(st.trading.gross_fils, st.trading.sales_fils - st.trading.returns_fils - st.trading.cogs_fils);
    const led = (await call('GET', '/api/accounting/ledger?account=2101&from=2000-01-01&to=2099-12-31')).body;
    assert.equal(led.balance_fils, bal('2101'));
    assert.equal(led.rows.length, 3);
  } finally {
    await close();
  }
});

test('حدود المستخدم: إخفاء الكلفة، حد الخصم، وأيام تعديل الفاتورة', async () => {
  const db = openDb(':memory:');
  const { server } = createApp(db, { env: {} });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  const call = async (method, path, body, cookie) => {
    const res = await fetch(base + path, { method, headers: { ...(body ? { 'Content-Type': 'application/json' } : {}), ...(cookie ? { Cookie: cookie } : {}) }, body: body ? JSON.stringify(body) : undefined });
    return { status: res.status, body: await res.json(), cookie: (res.headers.get('set-cookie') || '').split(';')[0] };
  };
  try {
    await call('POST', '/api/suppliers', { name: 'م' });
    const item = (await call('POST', '/api/items', { name: 'PANADOL', supplier_id: 1, tax_id: 2, cost_fils: 2000, sale_fils: 3000, strips_per_box: 1, pills_per_strip: 1 })).body;
    await call('POST', '/api/purchases', { type: 'purchase', supplier_id: 1, ref_no: 'A', lines: [{ item_id: item.id, qty: '20', cost_fils: 2000, sale_fils: 3000, expiry: '2099-01-01' }] });
    const lot = db.prepare('SELECT id FROM lots').get().id;
    const admin = (await call('POST', '/api/setup', { username: 'admin', name: 'المدير', password: 'secret1' })).cookie;
    await call('POST', '/api/users', { username: 'cash1', name: 'كاشير', password: 'secret2', role: 'cashier', permissions: ['sales', 'items_edit'], max_discount_pct: 10, edit_days: 1 }, admin);
    const c = (await call('POST', '/api/login', { username: 'cash1', password: 'secret2' })).cookie;

    // الكلفة مخفية عن الكاشير وظاهرة للمدير، وحفظه للمادة لا يمسّ الكلفة.
    const seen = (await call('GET', `/api/items/${item.id}`, null, c)).body;
    assert.equal(seen.cost_fils, undefined);
    assert.equal(seen.lots[0].cost_fils, undefined);
    assert.equal((await call('GET', `/api/items/${item.id}`, null, admin)).body.cost_fils, 2000);
    const put = await call('PUT', `/api/items/${item.id}`, { ...seen, cost_fils: 1, name: 'PANADOL X' }, c);
    assert.equal(put.status, 200);
    assert.equal(db.prepare('SELECT cost_fils FROM items WHERE id = ?').get(item.id).cost_fils, 2000);

    // حد الخصم.
    const line = { lines: [{ item_id: item.id, lot_id: lot, qty: '1' }] };
    const over = await call('POST', '/api/sales', { ...line, discount: { type: 'pct', value: 15 } }, c);
    assert.equal(over.status, 400);
    assert.match(over.body.error, /يتجاوز الحد/);
    const ok = await call('POST', '/api/sales', { ...line, discount: { type: 'pct', value: 10 } }, c);
    assert.equal(ok.status, 200);
    assert.equal(ok.body.cost_fils, undefined);
    assert.equal((await call('POST', '/api/sales', { ...line, discount: { type: 'pct', value: 50 } }, admin)).status, 200);

    // أيام التعديل: فاتورة عمرها 3 أيام لا يعدّلها من حدّه يوم واحد، ويعدّلها المدير.
    db.prepare("UPDATE documents SET doc_date = date('now', '-3 days') WHERE id = ?").run(ok.body.id);
    const late = await call('POST', '/api/sales', { ...line, replace_id: ok.body.id }, c);
    assert.equal(late.status, 400);
    assert.match(late.body.error, /خلال 1 يوم/);
    assert.equal((await call('POST', '/api/sales', { ...line, replace_id: ok.body.id }, admin)).status, 200);
  } finally {
    await new Promise((r) => server.close(r));
  }
});

test('نقاط الولاء: كسب، استبدال بخصم، وإلغاء مع حذف الفاتورة', async () => {
  const { call, db, a, close } = await start([], {});
  try {
    await call('PUT', '/api/loyalty/settings', { enabled: true, rate: 2, value_fils: 50 });
    const pt = (await call('POST', '/api/patients', { name: 'ليلى' })).body;
    const lot = db.prepare('SELECT id FROM lots WHERE item_id = ?').get(a.id);
    const line = { lines: [{ item_id: a.id, lot_id: lot.id, qty: '2' }], insurance: { patient_id: pt.id } };
    const s1 = (await call('POST', '/api/sales', line)).body; // 6.000 → 12 نقطة
    const points = async () => (await call('GET', '/api/patients?q=' + encodeURIComponent('ليلى'))).body[0].points;
    assert.equal(await points(), 12);
    assert.equal((await call('POST', '/api/sales', { ...line, redeem_points: 20, discount: { type: 'amount', value: 1000 } })).status, 400); // الرصيد لا يكفي
    assert.equal((await call('POST', '/api/sales', { ...line, redeem_points: 10 })).status, 400); // بلا خصم يغطيها
    const s2 = await call('POST', '/api/sales', { ...line, redeem_points: 10, discount: { type: 'amount', value: 500 } }); // يدفع 5.500 → +11، −10
    assert.equal(s2.status, 200);
    assert.equal(await points(), 12 - 10 + 11);
    await call('DELETE', `/api/documents/${s2.body.id}`);
    assert.equal(await points(), 12);
    await call('POST', `/api/patients/${pt.id}/points`, { points: 5, note: 'هدية' });
    assert.equal(await points(), 17);
    // إرجاع نصف الفاتورة الأولى يسحب نصف نقاطها، وحذف المرتجع يعيدها.
    const s1Line = db.prepare('SELECT id FROM document_lines WHERE document_id = ?').get(s1.id);
    const ret = await call('POST', '/api/sale-returns', { source_id: s1.id, lines: [{ source_line_id: s1Line.id, qty: '1' }] });
    assert.equal(ret.status, 200);
    assert.equal(await points(), 17 - 6);
    await call('DELETE', `/api/documents/${ret.body.id}`);
    assert.equal(await points(), 17);
  } finally { await close(); }
});

test('دمج الموردين وتعديل التجزئة بالجملة', async () => {
  const { call, db, a, close } = await start([], {});
  try {
    const dup = (await call('POST', '/api/suppliers', { name: '.مستودع أدوية الشهرة' })).body;
    await call('PUT', '/api/accounts/opening', { kind: 'supplier', supplier_id: 1, amount_fils: 3000 });
    await call('PUT', '/api/accounts/opening', { kind: 'supplier', supplier_id: dup.id, amount_fils: 2000 });
    await call('POST', '/api/purchases', { type: 'purchase', supplier_id: dup.id, ref_no: 'Z1', pay_mode: 'credit', lines: [{ item_id: a.id, qty: '1', cost_fils: 2000, sale_fils: 3000, expiry: '2099-01-01' }] });
    const groups = (await call('GET', '/api/suppliers/duplicates')).body;
    assert.equal(groups.length, 1);
    assert.equal(groups[0].length, 2);
    const merged = await call('POST', `/api/suppliers/${dup.id}/merge`, { into_id: 1 });
    assert.equal(merged.status, 200);
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM suppliers').get().n, 1);
    const pay = (await call('GET', '/api/accounts/payables')).body;
    assert.equal(pay[0].opening_fils, 5000);
    assert.equal(pay[0].purchases_fils, 2080);

    const item = (await call('POST', '/api/items', { name: 'STRIPS', supplier_id: 1, tax_id: 2, cost_fils: 2000, sale_fils: 6000, strips_per_box: 3, pills_per_strip: 10, strip_fils: 2100, pill_fils: 210 })).body;
    const list = (await call('GET', '/api/retail-items?q=STRIPS')).body;
    assert.equal(list.length, 1);
    assert.equal((await call('POST', '/api/retail-items', { rows: [{ id: item.id, strip_fils: 2000, pill_fils: 200 }] })).body.count, 1);
    assert.equal(db.prepare('SELECT pill_fils FROM items WHERE id = ?').get(item.id).pill_fils, 200);
    db.prepare('UPDATE items SET pill_fils = NULL WHERE id = ?').run(item.id);
    assert.equal((await call('GET', '/api/retail-items?missing=1')).body.length, 1);
  } finally { await close(); }
});

test('النسخة الاحتياطية: ملف SQLite صالح يحتوي البيانات', async () => {
  const { call, close } = await start([], {});
  try {
    const base = (await call('GET', '/api/me')).status; // الخادم يعمل
    assert.equal(base, 200);
  } finally { await close(); }
  const db = openDb(':memory:');
  const { server } = createApp(db, { env: {} });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  try {
    const res = await fetch(`http://127.0.0.1:${server.address().port}/api/backup`);
    if (db.dialect === 'postgres') {
      assert.equal(res.status, 410);
      assert.match((await res.json()).error, /PostgreSQL/);
      return;
    }
    assert.equal(res.status, 200);
    assert.match(res.headers.get('content-disposition'), /pharmacy-.*\.db/);
    const buf = Buffer.from(await res.arrayBuffer());
    assert.equal(buf.subarray(0, 15).toString(), 'SQLite format 3');
    assert.ok(buf.length > 50000);
  } finally { await new Promise((r) => server.close(r)); }
});

test('بلا اتصال: الكتالوج، وترحيل الفاتورة مرة واحدة بتاريخ بيعها', async () => {
  const { call, db, a, close } = await start([], {});
  try {
    const cat = (await call('GET', '/api/offline/catalog')).body;
    assert.equal(cat.items.length, 2);
    assert.ok(cat.items[0].lots.length && cat.items[0].tax_pct !== undefined && cat.lookups.settings.pharmacy_name);
    const files = (await call('GET', '/api/offline/files')).body;
    assert.ok(files.includes('/js/app.js') && files.includes('/css/app.css') && !files.includes('/sw.js'));
    const lot = db.prepare('SELECT id FROM lots WHERE item_id = ?').get(a.id);
    const yesterday = new Date(Date.now() - 86400000).toISOString().slice(0, 10);
    const body = { lines: [{ item_id: a.id, lot_id: lot.id, qty: '1' }], offline_id: 'abc12345-0001', offline_at: `${yesterday}T10:00:00.000Z` };
    const first = await call('POST', '/api/sales', body);
    const again = await call('POST', '/api/sales', body);
    assert.equal(first.status, 200);
    assert.equal(again.body.id, first.body.id);
    assert.equal(first.body.doc_date, yesterday);
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM documents WHERE type = 'sale'").get().n, 1);
    assert.equal(db.prepare('SELECT qty_base FROM lots WHERE id = ?').get(lot.id).qty_base, 9);
  } finally { await close(); }
});
