// المزامنة: جهاز الصيدلية (قاعدة محلية) يرحّل إلى نسخة المتابعة، وإدخال المحاسب هناك يُنفَّذ في الصيدلية.
import test from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../server/db.js';
import { createApp } from '../server/index.js';

const KEY = 'sync-key-0123456789abcdef';
async function listen(app) { await new Promise((r) => app.server.listen(0, '127.0.0.1', r)); return `http://127.0.0.1:${app.server.address().port}`; }
const api = (base) => async (method, path, body, headers = {}) => {
  const res = await fetch(base + path, { method, headers: { ...(body ? { 'Content-Type': 'application/json' } : {}), ...headers }, body: body ? JSON.stringify(body) : undefined });
  return { status: res.status, body: await res.json().catch(() => null), headers: res.headers };
};

test('ترحيل كامل ثم تغييرات، وإدخال المحاسب على الخادم يُنفَّذ في الصيدلية ويعود', async () => {
  const mirrorDb = openDb(':memory:');
  const mirror = createApp(mirrorDb, { env: { APP_ROLE: 'mirror', SYNC_KEY: KEY } });
  const mirrorBase = await listen(mirror);
  const shopDb = openDb(':memory:');
  // ردّ وهمي من نظام الفوترة: لا اتصال حقيقي بدائرة الضريبة في الاختبار.
  const einvSent = [];
  const fetchImpl = async (url, init) => { einvSent.push(url); return { ok: true, status: 200, json: async () => ({ EINV_RESULTS: { status: 'PASS', ERRORS: [] }, EINV_STATUS: 'SUBMITTED', EINV_QR: 'QR==' }) }; };
  const shop = createApp(shopDb, { env: {}, fetchImpl });
  const shopBase = await listen(shop);
  const s = api(shopBase);
  const m = api(mirrorBase);
  try {
    // بيانات قديمة على الخادم تُستبدل عند أول ترحيل
    mirrorDb.prepare("INSERT INTO suppliers (name) VALUES ('قديم على الخادم')").run();
    await s('POST', '/api/suppliers', { name: 'مستودع' });
    const item = (await s('POST', '/api/items', { name: 'PANADOL', supplier_id: 1, tax_id: 2, cost_fils: 2000, sale_fils: 3000, strips_per_box: 1, pills_per_strip: 1 })).body;
    await s('POST', '/api/purchases', { type: 'purchase', supplier_id: 1, ref_no: 'P1', lines: [{ item_id: item.id, qty: '10', cost_fils: 2000, sale_fils: 3000, expiry: '2099-01-01' }] });
    const admin = (await s('POST', '/api/setup', { username: 'admin', name: 'المدير', password: 'secret12' })).headers.get('set-cookie').split(';')[0];
    const as = (cookie) => ({ cookie });
    await s('POST', '/api/users', { username: 'acc', name: 'المحاسب', password: 'secret12', role: 'pharmacist', permissions: ['cash', 'accounting', 'reports', 'all_shifts'] }, as(admin));

    assert.equal((await s('PUT', '/api/sync-client', { url: mirrorBase, key: 'short' }, as(admin))).status, 400);
    assert.equal((await s('PUT', '/api/sync-client', { url: mirrorBase, key: KEY, minutes: 5 }, as(admin))).status, 200);
    const first = await s('POST', '/api/sync-client/run', {}, as(admin));
    assert.equal(first.status, 200, JSON.stringify(first.body));
    assert.deepEqual(first.body.errors, []);
    const count = (db, t) => db.prepare(`SELECT COUNT(*) AS n FROM ${t}`).get().n;
    for (const t of ['suppliers', 'items', 'lots', 'documents', 'document_lines', 'users']) assert.equal(count(mirrorDb, t), count(shopDb, t), t);
    assert.equal(mirrorDb.prepare("SELECT COUNT(*) AS n FROM suppliers WHERE name = 'قديم على الخادم'").get().n, 0);
    // مفتاح المزامنة لا يُرحَّل
    assert.equal(mirrorDb.prepare("SELECT COUNT(*) AS n FROM settings WHERE key LIKE 'sync_key%' OR key = 'sync_url'").get().n, 0);

    // بيع جديد في الصيدلية يصل بالترحيل التالي فقط كتغيير
    const lot = shopDb.prepare('SELECT id FROM lots').get().id;
    const sale = (await s('POST', '/api/sales', { lines: [{ item_id: item.id, lot_id: lot, qty: '2' }] }, as(admin))).body;
    const second = (await s('POST', '/api/sync-client/run', {}, as(admin))).body;
    assert.ok(second.pushed > 0 && second.pushed < 30, `pushed ${second.pushed}`);
    assert.equal(mirrorDb.prepare('SELECT total_fils FROM documents WHERE number = ?').get(sale.number).total_fils, sale.total_fils);
    assert.equal(mirrorDb.prepare('SELECT qty_base FROM lots WHERE id = ?').get(lot).qty_base, shopDb.prepare('SELECT qty_base FROM lots WHERE id = ?').get(lot).qty_base);

    // المحاسب يدخل على الخادم بحسابه المنقول من الصيدلية
    const accLogin = await m('POST', '/api/login', { username: 'acc', password: 'secret12' });
    const acc = accLogin.headers.get('set-cookie').split(';')[0];
    assert.equal((await m('GET', '/api/me', null, as(acc))).body.mirror, true);
    assert.equal((await m('GET', '/api/documents?type=sale', null, as(acc))).body.rows.length, 1);
    // البيع والمشتريات مرفوضة على نسخة المتابعة
    assert.equal((await m('POST', '/api/sales', { lines: [] }, as(acc))).status, 403);
    assert.equal((await m('POST', '/api/suppliers', { name: 'x' }, as(acc))).status, 403);
    // سند صرف من المحاسب: يُحفظ طلباً
    const cat = shopDb.prepare("INSERT INTO expense_categories (name) VALUES ('كهرباء')").run().lastInsertRowid;
    await s('POST', '/api/sync-client/run', {}, as(admin));
    const queued = await m('POST', '/api/cash/vouchers', { type: 'payment', kind: 'expense', category_id: Number(cat), amount_fils: 7500, method: 'cash', notes: 'فاتورة كهرباء' }, as(acc));
    assert.equal(queued.status, 202);
    assert.equal(queued.body.queued, true);
    assert.equal(count(mirrorDb, 'cash_vouchers'), 0);
    assert.equal((await m('GET', '/api/mirror/pending', null, as(acc))).body.length, 1);
    // طلب خاطئ يبقى ظاهراً كمتعذر
    await m('POST', '/api/cash/vouchers', { type: 'payment', kind: 'expense', amount_fils: 100, method: 'cash' }, as(acc));
    const third = (await s('POST', '/api/sync-client/run', {}, as(admin))).body;
    assert.equal(third.applied, 1);
    const v = shopDb.prepare('SELECT * FROM cash_vouchers').all();
    assert.equal(v.length, 1);
    assert.equal(v[0].amount_fils, 7500);
    assert.match(v[0].user_name, /المحاسب/);
    assert.equal(count(mirrorDb, 'cash_vouchers'), 1);
    const pending = (await m('GET', '/api/mirror/pending', null, as(acc))).body;
    assert.equal(pending.length, 1);
    assert.equal(pending[0].status, 'failed');
    // حذف في الصيدلية يصل إلى الخادم
    await s('DELETE', `/api/documents/${sale.id}`, null, as(admin));
    await s('POST', '/api/sync-client/run', {}, as(admin));
    assert.equal(mirrorDb.prepare("SELECT status FROM documents WHERE id = ?").get(sale.id)?.status !== 'posted', true);
    // المدير يعدّل إعدادات الفوترة والربط من الويب: تُحفظ طلباً وتُنفَّذ في الصيدلية، والمحاسب لا يستطيع.
    const webAdmin = (await m('POST', '/api/login', { username: 'admin', password: 'secret12' })).headers.get('set-cookie').split(';')[0];
    assert.equal((await m('PUT', '/api/jofotara/settings', { tin: '999' }, as(acc))).status, 403);
    assert.equal((await m('POST', '/api/suppliers', { name: 'من المحاسب' }, as(acc))).status, 403);
    assert.equal((await m('POST', '/api/import/smart-dump', {}, as(webAdmin))).status, 403);
    assert.equal((await m('POST', '/api/suppliers', { name: 'مورد من الويب' }, as(webAdmin))).status, 202);
    const set = await m('PUT', '/api/jofotara/settings', { client_id: 'cid-web', secret: 'web-secret', income_source: '16683693', tin: '12345678', name: 'صيدلية عين كارم' }, as(webAdmin));
    assert.equal(set.status, 202);
    assert.equal((await m('PUT', '/api/settings', { pharmacy_name: 'صيدلية من الويب' }, as(webAdmin))).status, 202);
    assert.equal(JSON.stringify((await m('GET', '/api/mirror/pending', null, as(webAdmin))).body).includes('web-secret'), false);
    await s('POST', '/api/sync-client/run', {}, as(admin));
    assert.equal(shopDb.prepare("SELECT value FROM settings WHERE key = 'jofotara_secret'").get().value, 'web-secret');
    assert.equal(shopDb.prepare("SELECT value FROM settings WHERE key = 'pharmacy_name'").get().value, 'صيدلية من الويب');
    await s('GET', '/api/jofotara/settings', null, as(admin));
    await s('POST', '/api/sync-client/run', {}, as(admin));
    // المفتاح السري لا يبقى على الخادم، لكن نسخة المتابعة تعرف أن الربط مكتمل.
    assert.equal(mirrorDb.prepare("SELECT COUNT(*) AS n FROM settings WHERE value LIKE '%web-secret%'").get().n, 0);
    const webSettings = (await m('GET', '/api/jofotara/settings', null, as(webAdmin))).body;
    assert.equal(webSettings.client_id, 'cid-web');
    assert.equal(webSettings.ready, true);
    assert.equal(shopDb.prepare("SELECT COUNT(*) AS n FROM suppliers WHERE name = 'مورد من الويب'").get().n, 1);

    // المدير يطلب ترحيل الفواتير إلى الفوترة من الويب: ينفّذه جهاز الصيدلية في الخلفية وتعود حالته.
    assert.equal((await s('POST', '/api/sales', { lines: [{ item_id: item.id, lot_id: lot, qty: '1' }] }, as(admin))).status, 200);
    const day = shopDb.prepare("SELECT doc_date FROM documents WHERE type = 'sale' AND status = 'posted' LIMIT 1").get().doc_date;
    {
      const before = einvSent.length;
      assert.equal((await m('POST', '/api/jofotara/batch-run', { from: day, to: day, methods: ['cash', 'card'] }, as(webAdmin))).status, 202);
      assert.equal((await m('POST', '/api/jofotara/batch', { from: day, to: day, methods: ['cash'] }, as(webAdmin))).status, 403);
      await s('POST', '/api/sync-client/run', {}, as(admin));
      for (let i = 0; i < 50 && (await s('GET', '/api/jofotara/job', null, as(admin))).body.status === 'running'; i++) await new Promise((r) => setTimeout(r, 20));
      const job = (await s('GET', '/api/jofotara/job', null, as(admin))).body;
      assert.equal(job.status, 'done');
      assert.equal(job.sent, einvSent.length - before);
      assert.ok(job.sent >= 1);
      await s('POST', '/api/sync-client/run', {}, as(admin));
      assert.equal((await m('GET', '/api/jofotara/job', null, as(webAdmin))).body.status, 'done');
      assert.equal(mirrorDb.prepare("SELECT COUNT(*) AS n FROM documents WHERE einv_status = 'SUBMITTED'").get().n, job.sent);
    }

    // المفتاح مطلوب
    assert.equal((await m('POST', '/api/sync/push', { reset: true }, { 'x-sync-key': 'wrong-key-0123456789' })).status, 401);
    assert.equal((await api(shopBase)('POST', '/api/sync/push', { reset: true }, { 'x-sync-key': KEY })).status, 404);
  } finally {
    shop.syncClient?.stop();
    await new Promise((r) => shop.server.close(r));
    await new Promise((r) => mirror.server.close(r));
  }
});
