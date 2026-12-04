import test from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../server/db.js';
import { createApp } from '../server/index.js';
import { calcPurchase, calcSale, parseSaleQty } from '../public/js/docs-calc.js';

async function start() {
  const db = openDb(':memory:');
  const { server } = createApp(db);
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  const call = async (method, path, body) => {
    const res = await fetch(base + path, { method, headers: body ? { 'Content-Type': 'application/json' } : undefined, body: body ? JSON.stringify(body) : undefined });
    return { status: res.status, body: await res.json() };
  };
  await call('POST', '/api/suppliers', { name: 'مستودع ادوية الشهرة' });
  const item = async (over) => (await call('POST', '/api/items', {
    name: 'VOTREX 75 MG/3 ML', supplier_id: 1, tax_id: 2, cost_fils: 33050, sale_fils: 43320, strips_per_box: 1, pills_per_strip: 1, ...over,
  })).body;
  return { db, call, item, close: () => new Promise((r) => server.close(r)) };
}

test('حساب الشراء يطابق فاتورة من البرنامج القديم (خصم بونص 15% وضريبة 4%)', () => {
  const c = calcPurchase({ lines: [{ qty: 1, bonus: 0, cost_fils: 33050, discount_pct: 15, discount_kind: 'bonus', tax_pct: 4 }] });
  assert.equal(c.lines[0].net_fils, 28739);
  assert.equal(c.lines[0].tax_fils, 1150); // 1.1496 في القديم
  assert.equal(c.total_fils, 29889);
});

test('البونص يوزَّع على الكلفة، وخصم الفاتورة يوزَّع على السطور', () => {
  const c = calcPurchase({
    lines: [
      { qty: 10, bonus: 2, cost_fils: 1200, tax_pct: 4 },
      { qty: 5, bonus: 0, cost_fils: 2000, tax_pct: 16 },
    ],
    discount: { type: 'amount', value: 2200 },
  });
  assert.equal(c.invoice_discount_fils, 2200);
  assert.equal(c.net_fils, 19800);
  assert.equal(c.lines[0].net_fils + c.lines[1].net_fils, 19800);
  assert.equal(c.lines[0].unit_cost_fils, 900); // 10,800 على 12 علبة
});

test('حساب البيع: خصم السطر يُطرح من النهائي دائماً، والسعر النهائي يحسب الخصم', () => {
  // الفاتورة 14 من البرنامج القديم: السطور 25.758 بعد خصم 10% على سطرين.
  const lines = [
    { boxes: 1, units: 0, box_fils: 12960, tax_pct: 4 },
    { boxes: 1, units: 0, box_fils: 5450, discount_pct: 10, tax_pct: 4 },
    { boxes: 1, units: 0, box_fils: 8770, discount_pct: 10, tax_pct: 4 },
  ];
  assert.equal(calcSale({ lines }).total_fils, 25758);
  const final = calcSale({ lines, discount: { type: 'final', value: 25000 } });
  assert.equal(final.total_fils, 25000);
  assert.equal(final.invoice_discount_fils, 758);
  assert.equal(final.lines.reduce((s, l) => s + l.total_fils, 0), 25000);
});

test('الكمية 2.003 = علبتان و3 وحدات', () => {
  assert.deepEqual(parseSaleQty('2.003'), { boxes: 2, units: 3 });
  assert.deepEqual(parseSaleQty('0.001'), { boxes: 0, units: 1 });
  assert.equal(parseSaleQty('0'), null);
});

test('فاتورة مشتريات: رقم سند، تشغيلة، تحديث السعر، ومنع تكرار رقم فاتورة المورد', async () => {
  const { db, call, item, close } = await start();
  const votrex = await item();
  const invoice = {
    type: 'purchase', supplier_id: 1, ref_no: '260120672', doc_date: '2026-12-03', pay_mode: 'credit', due_days: 30,
    lines: [{ item_id: votrex.id, qty: '2', bonus: '0', cost_fils: 33050, sale_fils: 43320, expiry: '2029-05-01', discount_pct: 15, discount_kind: 'bonus' }],
  };
  const saved = await call('POST', '/api/purchases', invoice);
  assert.equal(saved.status, 200);
  assert.equal(saved.body.number, 'PUR-000001');
  assert.equal(saved.body.net_fils, 57478);
  assert.equal(saved.body.due_date, '2027-01-02');

  const lot = db.prepare('SELECT * FROM lots WHERE item_id = ?').get(votrex.id);
  assert.equal(lot.qty_base, 2);
  assert.equal(lot.cost_fils, 28739);
  assert.equal(lot.expiry, '2029-05-01');

  const dup = await call('POST', '/api/purchases', invoice);
  assert.equal(dup.status, 400);
  assert.match(dup.body.error, /PUR-000001/);

  // شراء ثانٍ بسعر بيع أعلى: تشغيلة ثانية، والرصيد القديم يبقى على سعره.
  const second = await call('POST', '/api/purchases', {
    ...invoice, ref_no: '260120999',
    lines: [{ item_id: votrex.id, qty: '1', cost_fils: 35000, sale_fils: 45860, expiry: '2029-05-01' }],
  });
  assert.equal(second.body.number, 'PUR-000002');
  const loaded = (await call('GET', `/api/items/${votrex.id}`)).body;
  assert.deepEqual(loaded.lots.map((l) => [l.sale_fils, l.qty_base]), [[43320, 2], [45860, 1]]);
  assert.equal(loaded.sale_fils, 45860);
  assert.equal(loaded.cost_fils, 35000);

  // سند الإدخال غير ضريبي وله تسلسل مستقل.
  const stockIn = await call('POST', '/api/purchases', {
    type: 'stock_in', pay_mode: 'cash', lines: [{ item_id: votrex.id, qty: '1', cost_fils: 30000, sale_fils: 43320, expiry: '2029-05-01' }],
  });
  assert.equal(stockIn.body.number, 'IN-000001');
  assert.equal(stockIn.body.tax_fils, 0);
  assert.equal(db.prepare('SELECT qty_base FROM lots WHERE item_id = ? AND sale_fils = 43320').get(votrex.id).qty_base, 3);

  assert.equal((await call('GET', '/api/documents?type=purchase')).body.total, 2);
  await close();
});

test('الشراء: الحقول الإلزامية', async () => {
  const { call, item, close } = await start();
  const it = await item();
  const line = { item_id: it.id, qty: '1', cost_fils: 1000, sale_fils: 1300, expiry: '2028-01-01' };
  assert.equal((await call('POST', '/api/purchases', { type: 'purchase', ref_no: '1', lines: [line] })).body.field, 'supplier_id');
  assert.equal((await call('POST', '/api/purchases', { type: 'purchase', supplier_id: 1, lines: [line] })).body.field, 'ref_no');
  assert.match((await call('POST', '/api/purchases', { type: 'purchase', supplier_id: 1, ref_no: '1', lines: [{ ...line, expiry: '' }] })).body.error, /تاريخ انتهاء/);
  assert.match((await call('POST', '/api/purchases', { type: 'purchase', supplier_id: 1, ref_no: '1', lines: [] })).body.error, /مادة واحدة/);
  await close();
});

test('فاتورة بيع: بالتجزئة، خصم بالسعر النهائي، تقسيم الدفع، وخصم الرصيد', async () => {
  const { db, call, item, close } = await start();
  const panadol = await item({ name: 'PANADOL EXTRA (72TABLETS)', cost_fils: 4550, sale_fils: 5960, strips_per_box: 6, pills_per_strip: 12, strip_fils: 1000, pill_fils: 90 });
  await call('POST', '/api/purchases', {
    type: 'purchase', supplier_id: 1, ref_no: 'A1', lines: [{ item_id: panadol.id, qty: '3', cost_fils: 4550, sale_fils: 5960, expiry: '2099-05-01' }],
  });
  const lot = db.prepare('SELECT * FROM lots WHERE item_id = ?').get(panadol.id);
  assert.equal(lot.qty_base, 216);

  // علبة + شريطان، والزبون يدفع 7.500 بدل 7.960: جزء نقدي وجزء بطاقة.
  const sale = await call('POST', '/api/sales', {
    lines: [{ item_id: panadol.id, lot_id: lot.id, qty: '1.002', unit: 'strip' }],
    discount: { type: 'final', value: 7500 },
    payments: [{ method: 'cash', amount_fils: 2500 }, { method: 'card', amount_fils: 5000 }],
  });
  assert.equal(sale.status, 200);
  assert.equal(sale.body.number, 'SAL-000001');
  assert.equal(sale.body.gross_fils, 7960);
  assert.equal(sale.body.invoice_discount_fils, 460);
  assert.equal(sale.body.total_fils, 7500);
  assert.equal(sale.body.pay_mode, 'split');
  assert.equal(sale.body.lines[0].qty_base, 96); // 72 + شريطان × 12
  assert.equal(sale.body.cost_fils, Math.round((4550 * 96) / 72));
  assert.equal(db.prepare('SELECT qty_base FROM lots WHERE id = ?').get(lot.id).qty_base, 120);

  // حبتان بطريقة 0.002
  const pills = await call('POST', '/api/sales', { lines: [{ item_id: panadol.id, lot_id: lot.id, qty: '0.002', unit: 'pill' }] });
  assert.equal(pills.body.total_fils, 180);
  assert.equal(db.prepare('SELECT qty_base FROM lots WHERE id = ?').get(lot.id).qty_base, 118);

  const today = (await call('GET', '/api/sales/today')).body;
  assert.equal(today.count, 2);
  assert.equal(today.total_fils, 7680);
  assert.deepEqual(Object.fromEntries(today.methods.map((m) => [m.method, m.amount_fils])), { card: 5000, cash: 2680 });
  await close();
});

test('البيع: منع البيع بلا رصيد كافٍ، منع المنتهي، ومطابقة الدفعات', async () => {
  const { db, call, item, close } = await start();
  const it = await item({ name: 'AMOCLAN', cost_fils: 3730, sale_fils: 4890 });
  await call('POST', '/api/purchases', {
    type: 'purchase', supplier_id: 1, ref_no: 'B1',
    lines: [
      { item_id: it.id, qty: '1', cost_fils: 3730, sale_fils: 4890, expiry: '2099-01-01' },
      { item_id: it.id, qty: '5', cost_fils: 3730, sale_fils: 4890, expiry: '2020-01-01' },
    ],
  });
  const [good, expired] = db.prepare('SELECT * FROM lots WHERE item_id = ? ORDER BY expiry DESC').all(it.id);

  const tooMany = await call('POST', '/api/sales', { lines: [{ item_id: it.id, lot_id: good.id, qty: '2' }] });
  assert.equal(tooMany.status, 400);
  assert.match(tooMany.body.error, /لا يكفي/);

  const old = await call('POST', '/api/sales', { lines: [{ item_id: it.id, lot_id: expired.id, qty: '1' }] });
  assert.match(old.body.error, /منتهية الصلاحية/);

  const mismatch = await call('POST', '/api/sales', { lines: [{ item_id: it.id, lot_id: good.id, qty: '1' }], payments: [{ method: 'cash', amount_fils: 1000 }] });
  assert.equal(mismatch.body.field, 'payments');

  const credit = await call('POST', '/api/sales', { lines: [{ item_id: it.id, lot_id: good.id, qty: '1' }], payments: [{ method: 'credit', amount_fils: 4890 }] });
  assert.equal(credit.body.field, 'party_name');

  // لم يتغير الرصيد بعد المحاولات المرفوضة.
  assert.equal(db.prepare('SELECT qty_base FROM lots WHERE id = ?').get(good.id).qty_base, 1);
  await close();
});
