// قراءة رمز GS1 (DataMatrix/QR) على العبوات: المادة برقم GTIN مع تاريخ الانتهاء والتشغيلة.
import test from 'node:test';
import assert from 'node:assert/strict';
import { parseGs1, looseCodes } from '../public/js/gs1.js';
import { openDb } from '../server/db.js';
import { createApp } from '../server/index.js';

const PANADOL = '01062911091204901729022810427V2177769258530986';

test('تحليل الرمز: بفواصل، بلا فواصل، وبالأقواس', () => {
  const want = { gtin: '06291109120490', expiry: '2029-02-28', batch: '427V', serial: '77769258530986' };
  for (const code of [PANADOL, '0106291109120490\u001d1729022810427V\u001d2177769258530986', '(01)06291109120490(17)290228(10)427V(21)77769258530986', `]d2${PANADOL}`]) {
    const p = parseGs1(code);
    for (const [k, v] of Object.entries(want)) assert.equal(p[k], v, `${k} in ${code}`);
    assert.deepEqual(p.codes, ['06291109120490', '6291109120490']);
  }
  // اليوم 00 يعني آخر الشهر، والتشغيلة قبل التاريخ
  assert.equal(parseGs1('010629110912049017290200').expiry, '2029-02-28');
  assert.equal(parseGs1('01062911091204901029A21B17271231').batch, '29A21B');
  // ترتيب آخر شائع: التسلسلي أولاً ثم الانتهاء ثم التشغيلة، بلا فواصل
  const jfda = parseGs1('0106251159027194211234567890ABCD17280930102401234');
  assert.deepEqual([jfda.serial, jfda.expiry, jfda.batch], ['1234567890ABCD', '2028-09-30', '2401234']);
  const full = parseGs1('0106251159027194112401151727011410BN1234521SN9988776655');
  assert.deepEqual([full.produced, full.expiry, full.batch, full.serial], ['2024-01-15', '2027-01-14', 'BN12345', 'SN9988776655']);
  // حقل غير شائع في الذيل: تبقى المادة وتاريخها
  assert.equal(parseGs1('010625115902719417280930392012345').expiry, '2028-09-30');
  assert.equal(parseGs1('0106251159027194240ABC').gtin, '06251159027194');
  // أرقام عربية-هندية من لوحة مفاتيح عربية
  assert.equal(parseGs1('٠١٠٦٢٥١١٥٩٠٢٧١٩٤١٧٢٨٠١٣١١٠AB12').batch, 'AB12');
  // باركود عادي ليس رمز GS1
  assert.equal(parseGs1('6291109120490'), null);
  assert.equal(parseGs1('PANADOL'), null);
  assert.ok(looseCodes('629110912049017290').includes('6291109120490'));
});

test('البحث بالرمز: الباركود العادي ورمز العبوة يوصلان إلى المادة نفسها', async () => {
  const db = openDb(':memory:');
  const { server } = createApp(db, { env: {} });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  const call = async (method, path, body) => { const res = await fetch(base + path, { method, headers: { 'Content-Type': 'application/json' }, body: body ? JSON.stringify(body) : undefined }); return { status: res.status, body: await res.json() }; };
  try {
    await call('POST', '/api/suppliers', { name: 'م' });
    const item = (await call('POST', '/api/items', { name: 'PANADOL', supplier_id: 1, tax_id: 2, cost_fils: 1000, sale_fils: 1500, strips_per_box: 1, pills_per_strip: 1, barcodes: ['6291109120490'] })).body;
    const plain = await call('GET', '/api/items/by-code/6291109120490');
    assert.equal(plain.body.id, item.id);
    assert.equal(plain.body.scan, undefined);
    const qr = await call('GET', `/api/items/by-code/${encodeURIComponent(PANADOL)}`);
    assert.equal(qr.body.id, item.id);
    assert.deepEqual({ expiry: qr.body.scan.expiry, batch: qr.body.scan.batch, serial: qr.body.scan.serial }, { expiry: '2029-02-28', batch: '427V', serial: '77769258530986' });
    assert.equal((await call('GET', `/api/items/by-code/${encodeURIComponent('0106291109120490\u001d17290228\u001d10427V')}`)).body.scan.batch, '427V');
    assert.equal((await call('GET', '/api/items/by-code/629110912049017290')).body.id, item.id);
    const unknown = await call('GET', '/api/items/by-code/01012345678901281729022810X');
    assert.equal(unknown.status, 404);
    assert.match(unknown.body.error, /12345678901281|1234567890128/);
  } finally { await new Promise((r) => server.close(r)); }
});
