import test from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../server/db.js';
import { createApp } from '../server/index.js';

async function start() {
  const db = openDb(':memory:');
  const { server } = createApp(db);
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  const call = async (method, path, body) => {
    const res = await fetch(base + path, {
      method,
      headers: body ? { 'Content-Type': 'application/json' } : undefined,
      body: body ? JSON.stringify(body) : undefined,
    });
    return { status: res.status, body: await res.json() };
  };
  return { db, call, close: () => new Promise((r) => server.close(r)) };
}

const baseItem = (over = {}) => ({
  name: 'VOLTFAST 50MG 30SACHETS', supplier_id: 1, tax_id: 2, cost_fils: 3990, sale_fils: 5230,
  strips_per_box: 1, pills_per_strip: 30, pill_fils: 200, ...over,
});

test('تعريف مادة: كود تلقائي، باركودات متعددة، وبحث', async () => {
  const { call, close } = await start();
  await call('POST', '/api/suppliers', { name: 'مستودع أدوية حسام النمر' });

  const created = await call('POST', '/api/items', baseItem({ barcodes: ['6251617002435', '6251617002436'] }));
  assert.equal(created.status, 200);
  assert.equal(created.body.code, '20000001');
  assert.deepEqual(created.body.barcodes, ['6251617002435', '6251617002436']);

  const second = await call('POST', '/api/items', baseItem({ name: 'PANADOL 500MG', barcodes: [] }));
  assert.equal(second.body.code, '20000002');

  const byBarcode = await call('GET', '/api/items?q=6251617002436');
  assert.equal(byBarcode.body.total, 1);
  assert.equal(byBarcode.body.rows[0].name, 'VOLTFAST 50MG 30SACHETS');

  const byName = await call('GET', '/api/items?q=pana');
  assert.equal(byName.body.rows[0].name, 'PANADOL 500MG');

  const dup = await call('POST', '/api/items', baseItem({ name: 'OTHER', barcodes: ['6251617002435'] }));
  assert.equal(dup.status, 400);
  assert.match(dup.body.error, /مستخدم للمادة/);
  await close();
});

test('الحقول الإلزامية: بيانات التجزئة وسعر البيع، والمورد اختياري', async () => {
  const { call, close } = await start();
  await call('POST', '/api/suppliers', { name: 'مورد' });

  // المورد اختياري: كثير من مواد البرنامج القديم بلا مورد.
  const noSupplier = await call('POST', '/api/items', baseItem({ supplier_id: null }));
  assert.equal(noSupplier.status, 200);
  assert.equal((await call('GET', '/api/items')).body.rows[0].supplier_name, null);
  assert.equal((await call('POST', '/api/items', baseItem({ sale_fils: 0 }))).body.field, 'sale_fils');
  assert.equal((await call('POST', '/api/items', baseItem({ pills_per_strip: '' }))).body.field, 'pills_per_strip');
  assert.equal((await call('POST', '/api/items', baseItem({ pill_fils: null }))).body.field, 'pill_fils');
  await close();
});

test('البدائل: تلقائية بالاسم العلمي مع إضافة واستبعاد يدوي', async () => {
  const { call, close } = await start();
  await call('POST', '/api/suppliers', { name: 'مورد' });
  const sci = (await call('POST', '/api/scientific-names', { name: 'Diclofenac' })).body.id;

  const a = (await call('POST', '/api/items', baseItem({ name: 'A', scientific_id: sci }))).body;
  const b = (await call('POST', '/api/items', baseItem({ name: 'B', scientific_id: sci }))).body;
  const c = (await call('POST', '/api/items', baseItem({ name: 'C' }))).body;

  let alts = (await call('GET', `/api/items/${a.id}`)).body.alternatives;
  assert.deepEqual(alts.map((x) => [x.name, x.source, x.excluded]), [['B', 'auto', false]]);

  alts = (await call('PUT', `/api/items/${a.id}/alternatives/${c.id}`, { kind: 'include' })).body;
  assert.deepEqual(alts.map((x) => x.name), ['B', 'C']);
  // البديل اليدوي يظهر بالاتجاهين.
  assert.deepEqual((await call('GET', `/api/items/${c.id}`)).body.alternatives.map((x) => x.name), ['A']);

  alts = (await call('PUT', `/api/items/${a.id}/alternatives/${b.id}`, { kind: 'exclude' })).body;
  assert.equal(alts.find((x) => x.name === 'B').excluded, true);
  await close();
});

test('الحذف والتعديل: حماية المادة ذات الرصيد وسجل التعديلات', async () => {
  const { db, call, close } = await start();
  await call('POST', '/api/suppliers', { name: 'مورد' });
  const item = (await call('POST', '/api/items', baseItem())).body;

  db.prepare('INSERT INTO lots (item_id, expiry, cost_fils, sale_fils, qty_base) VALUES (?, ?, ?, ?, ?)').run(item.id, '2028-02-01', 3990, 5230, 45);

  const loaded = (await call('GET', `/api/items/${item.id}`)).body;
  assert.equal(loaded.stock_boxes, 1.5);
  assert.equal(loaded.stock_text, '1.015'); // علبة و15 وحدة بطريقة البرنامج القديم

  assert.equal((await call('DELETE', `/api/items/${item.id}`)).status, 400);
  // 30 وحدة لا تتحول إلى 20 مع وجود رصيد، لكنها تتحول إلى مضاعفها (3 أشرطة × 20) وتُضرب الأرصدة.
  const repack = await call('PUT', `/api/items/${item.id}`, baseItem({ pills_per_strip: 20 }));
  assert.equal(repack.status, 400);
  const doubled = await call('PUT', `/api/items/${item.id}`, baseItem({ strips_per_box: 3, pills_per_strip: 20, strip_fils: 1750 }));
  assert.equal(doubled.status, 200);
  assert.equal(doubled.body.qty_base, 90);
  assert.equal(doubled.body.stock_boxes, 1.5);
  await call('PUT', `/api/items/${item.id}`, baseItem({ strips_per_box: 3, pills_per_strip: 20, strip_fils: 1750 }));

  const priced = await call('PUT', `/api/items/${item.id}`, baseItem({ strips_per_box: 3, pills_per_strip: 20, strip_fils: 1750, sale_fils: 5500 }));
  assert.equal(priced.body.sale_fils, 5500);

  const log = db.prepare("SELECT action FROM audit_log WHERE entity = 'items' ORDER BY id").all();
  assert.deepEqual(log.map((l) => l.action), ['create', 'update', 'update', 'update']);

  assert.equal((await call('DELETE', '/api/suppliers/1')).status, 400);
  await close();
});

test('ملخص المواد وفلتر النواقص', async () => {
  const { call, close } = await start();
  await call('POST', '/api/suppliers', { name: 'مورد' });
  await call('POST', '/api/items', baseItem({ reorder_level: 2 }));
  const summary = (await call('GET', '/api/items/summary')).body;
  assert.equal(summary.total, 1);
  assert.equal(summary.out_of_stock, 1);
  assert.equal(summary.at_reorder, 1);
  assert.equal((await call('GET', '/api/items?stock=low')).body.total, 1);
  await close();
});
