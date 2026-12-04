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
    const res = await fetch(base + path, { method, headers: body ? { 'Content-Type': 'application/json' } : undefined, body: body ? JSON.stringify(body) : undefined });
    return { status: res.status, body: await res.json() };
  };
  await call('POST', '/api/suppliers', { name: 'مستودع ادوية الشهرة' });
  const item = (await call('POST', '/api/items', {
    name: 'PANADOL EXTRA (72TABLETS)', supplier_id: 1, tax_id: 2, cost_fils: 4550, sale_fils: 5960, strips_per_box: 6, pills_per_strip: 12, strip_fils: 1000, pill_fils: 90,
  })).body;
  await call('POST', '/api/purchases', { type: 'purchase', supplier_id: 1, ref_no: 'A1', lines: [{ item_id: item.id, qty: '5', cost_fils: 4550, sale_fils: 5960, expiry: '2099-05-01' }] });
  const lot = () => db.prepare('SELECT * FROM lots WHERE item_id = ? AND sale_fils = 5960').get(item.id);
  return { db, call, item, lot, close: () => new Promise((r) => server.close(r)) };
}

test('مرتجع بيع مرتبط بالفاتورة: يرد المبلغ بنسبة الكمية ويعيد الرصيد، ولا يتجاوز المباع', async () => {
  const { call, item, lot, close } = await start();
  // بيع علبتين بخصم على الفاتورة: 11.920 يدفع الزبون 10.000
  const sale = (await call('POST', '/api/sales', { lines: [{ item_id: item.id, lot_id: lot().id, qty: '2' }], discount: { type: 'final', value: 10000 } })).body;
  assert.equal(lot().qty_base, 216);

  const ret = await call('POST', '/api/sale-returns', { source_id: sale.id, lines: [{ source_line_id: sale.lines[0].id, qty: '1' }] });
  assert.equal(ret.status, 200);
  assert.equal(ret.body.number, 'RSL-000001');
  assert.equal(ret.body.total_fils, 5000); // نصف ما دُفع فعلاً، لا سعر القائمة
  assert.equal(lot().qty_base, 288);

  const again = await call('POST', '/api/sale-returns', { source_id: sale.id, lines: [{ source_line_id: sale.lines[0].id, qty: '2' }] });
  assert.equal(again.status, 400);
  assert.match(again.body.error, /المتاح للإرجاع 1/);
  assert.equal((await call('GET', `/api/documents/${sale.id}`)).body.lines[0].returned_base, 72);
  await close();
});

test('مرتجع بيع حر بالتجزئة', async () => {
  const { call, item, lot, close } = await start();
  const ret = await call('POST', '/api/sale-returns', { lines: [{ item_id: item.id, lot_id: lot().id, qty: '0.002', unit: 'strip' }], pay_mode: 'card' });
  assert.equal(ret.body.total_fils, 2000);
  assert.equal(lot().qty_base, 360 + 24);
  await close();
});

test('مرتجع شراء وسند إخراج وإتلاف: تخرج بالكلفة وتخصم من التشغيلة', async () => {
  const { call, item, lot, close } = await start();
  const line = { item_id: item.id, lot_id: lot().id, qty: '1' };

  const rp = await call('POST', '/api/stock-vouchers', { type: 'purchase_return', supplier_id: 1, lines: [line] });
  assert.equal(rp.body.number, 'RPU-000001');
  assert.equal(rp.body.net_fils, 4550);
  assert.equal(rp.body.tax_fils, 182); // ضريبة 4%
  assert.equal(rp.body.pay_mode, 'credit');

  assert.equal((await call('POST', '/api/stock-vouchers', { type: 'stock_out', lines: [line] })).body.field, 'reason');
  assert.equal((await call('POST', '/api/stock-vouchers', { type: 'stock_out', reason: 'loan_out', lines: [line] })).body.field, 'supplier_id');
  const out = await call('POST', '/api/stock-vouchers', { type: 'stock_out', reason: 'owner', lines: [{ ...line, qty: '0.012' }] });
  assert.equal(out.body.number, 'OUT-000001');
  assert.equal(out.body.total_fils, Math.round((4550 * 12) / 72));
  assert.equal(out.body.tax_fils, 0);

  const dsp = await call('POST', '/api/stock-vouchers', { type: 'dispose', reason: 'damaged', lines: [line] });
  assert.equal(dsp.body.number, 'DSP-000001');
  assert.equal(lot().qty_base, 360 - 72 - 12 - 72);

  const tooMany = await call('POST', '/api/stock-vouchers', { type: 'dispose', reason: 'expired', lines: [{ ...line, qty: '9' }] });
  assert.match(tooMany.body.error, /لا يكفي/);
  await close();
});

test('تعديل تشغيلة: تاريخ وسعر، والدمج عند التطابق مع تشغيلة أخرى', async () => {
  const { db, call, item, lot, close } = await start();
  await call('POST', '/api/purchases', { type: 'purchase', supplier_id: 1, ref_no: 'A2', lines: [{ item_id: item.id, qty: '1', cost_fils: 5000, sale_fils: 6500, expiry: '2099-09-01' }] });
  const second = db.prepare('SELECT * FROM lots WHERE item_id = ? AND sale_fils = 6500').get(item.id);

  assert.equal((await call('PUT', `/api/lots/${second.id}`, { expiry: '2100-01-01', sale_fils: 6600 })).status, 200);
  assert.equal(db.prepare('SELECT expiry, sale_fils FROM lots WHERE id = ?').get(second.id).sale_fils, 6600);

  // جعلها مطابقة للتشغيلة الأولى يدمج الكميتين
  await call('PUT', `/api/lots/${second.id}`, { expiry: '2099-05-01', sale_fils: 5960 });
  assert.equal(lot().qty_base, 432);
  assert.equal(db.prepare('SELECT qty_base FROM lots WHERE id = ?').get(second.id).qty_base, 0);
  assert.equal((await call('PUT', `/api/lots/${second.id}`, { sale_fils: 0 })).body.field, 'sale_fils');
  await close();
});

test('كشف حركة مادة: الداخل والصادر والرصيد', async () => {
  const { call, item, lot, close } = await start();
  await call('POST', '/api/sales', { lines: [{ item_id: item.id, lot_id: lot().id, qty: '1.006', unit: 'pill' }] });
  const m = (await call('GET', `/api/items/${item.id}/movements`)).body;
  assert.equal(m.rows.length, 2);
  assert.equal(m.rows[0].type, 'sale');
  assert.equal(m.rows[0].out_text, '1.006');
  assert.equal(m.in_text, '5');
  assert.equal(m.stock_text, '3.066'); // 360 - 78 = 282 حبة = 3 علب و66 حبة
  await close();
});

test('مرتجع من فاتورة أرشيف دُفع فيها أقل من مجموع سطورها: يُرد بنسبة المدفوع', async () => {
  const { db, call, item, close } = await start();
  // فاتورة أرشيف: سطر واحد بمجموع 6.296 والمدفوع 5.268 (كما في فاتورة تأمين من البرنامج القديم)
  const docId = Number(db.prepare(`INSERT INTO documents (type, number, seq, doc_date, pay_mode, gross_fils, net_fils, tax_fils, total_fils, legacy)
    VALUES ('sale', 'SAL-009630', 9630, '2026-12-04', 'credit', 6296, 5268, 0, 5268, 1)`).run().lastInsertRowid);
  const lineId = Number(db.prepare(`INSERT INTO document_lines (document_id, line_no, item_id, expiry, qty_base, qty_text, price_fils, gross_fils, net_fils, total_fils, cost_fils)
    VALUES (?, 1, ?, '2099-05-01', 144, '2', 3148, 6296, 6296, 6296, 4000)`).run(docId, item.id).lastInsertRowid);
  const ret = await call('POST', '/api/sale-returns', { source_id: docId, lines: [{ source_line_id: lineId, qty: '1' }] });
  assert.equal(ret.status, 200);
  assert.equal(ret.body.total_fils, 2634); // نصف 5.268
  // الفاتورة بلا تشغيلة: يرجع الرصيد إلى تشغيلة بنفس التاريخ والسعر
  assert.equal(db.prepare('SELECT qty_base FROM lots WHERE item_id = ? AND sale_fils = 3148').get(item.id).qty_base, 72);
  await close();
});
