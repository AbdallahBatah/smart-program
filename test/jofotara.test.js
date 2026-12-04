import test from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../server/db.js';
import { createApp } from '../server/index.js';
import { einvLines, buildInvoiceXml } from '../server/routes/jofotara.js';

test('سطور الفوترة: المعادلات تنطبق بدقة والمجاميع تطابق ما دفعه الزبون', () => {
  const lines = einvLines([
    { item_name: 'A', qty_base: 2, strips_per_box: 1, pills_per_strip: 1, tax_pct: 4, total_fils: 6000 },
    { item_name: 'B', qty_base: 3, strips_per_box: 2, pills_per_strip: 10, tax_pct: 16, total_fils: 1235 },
    { item_name: 'C', qty_base: 1, strips_per_box: 1, pills_per_strip: 1, tax_pct: 0, total_fils: 500 },
  ]);
  for (const l of lines) {
    assert.ok(Math.abs(l.qty * l.price - l.net) < 1e-6);
    assert.ok(Math.abs(l.net * (l.rate / 100) - l.tax) < 1e-9);
    assert.ok(Math.abs(l.net + l.tax - l.total) < 1e-9);
  }
  assert.ok(Math.abs(lines.reduce((s, l) => s + l.total, 0) - 7.735) < 1e-9);
  assert.equal(lines[1].qty, 0.15);
  assert.deepEqual(lines.map((l) => l.category), ['S', 'S', 'Z']);
});

test('ملف XML: سطر واحد، ترتيب العناصر حسب الدليل، وفاتورة الإرجاع تشير إلى الأصلية', () => {
  const seller = { tin: '12345678', name: 'صيدلية <عين> كارم', incomeSource: '16683693' };
  const lines = einvLines([{ item_name: 'PANADOL & CO', qty_base: 2, strips_per_box: 1, pills_per_strip: 1, tax_pct: 4, total_fils: 6000 }]);
  const doc = { type: 'sale', number: 'SAL-000001', einv_uuid: 'u-1', einv_icv: 7, doc_date: '2026-12-04', pay_mode: 'cash', insurance_fils: 0 };
  const xml = buildInvoiceXml({ doc, lines, seller });
  assert.ok(!xml.includes('\n'));
  assert.ok(xml.startsWith('<?xml version="1.0" encoding="UTF-8"?><Invoice xmlns="urn:oasis:names:specification:ubl:schema:xsd:Invoice-2" xmlns:cac='));
  assert.ok(xml.includes('<cbc:InvoiceTypeCode name="012">388</cbc:InvoiceTypeCode>'));
  assert.ok(xml.includes('<cbc:ID>ICV</cbc:ID><cbc:UUID>7</cbc:UUID>'));
  assert.ok(xml.includes('<cbc:CompanyID>12345678</cbc:CompanyID>'));
  assert.ok(xml.includes('صيدلية &lt;عين&gt; كارم'));
  assert.ok(xml.includes('<cbc:Name>PANADOL &amp; CO</cbc:Name>'));
  assert.ok(xml.includes('<cac:SellerSupplierParty><cac:Party><cac:PartyIdentification><cbc:ID>16683693</cbc:ID>'));
  assert.ok(xml.includes('<cbc:Percent>4</cbc:Percent>'));
  assert.ok(xml.includes('<cbc:PayableAmount currencyID="JO">6.000</cbc:PayableAmount>'));
  assert.ok(xml.includes('<cbc:TaxExclusiveAmount currencyID="JO">5.769230769</cbc:TaxExclusiveAmount>'));
  const order = ['<cbc:ProfileID>', '<cbc:ID>SAL', '<cbc:IssueDate>', '<cbc:InvoiceTypeCode', '<cac:AdditionalDocumentReference>', '<cac:AccountingSupplierParty>', '<cac:AccountingCustomerParty>', '<cac:SellerSupplierParty>', '<cac:AllowanceCharge>', '<cac:TaxTotal>', '<cac:LegalMonetaryTotal>', '<cac:InvoiceLine>'];
  order.reduce((pos, tag) => { const at = xml.indexOf(tag, pos); assert.ok(at >= pos && at >= 0, tag); return at; }, 0);

  const ret = buildInvoiceXml({ doc: { ...doc, type: 'sale_return', number: 'RSL-000001', einv_uuid: 'u-2', einv_icv: 8, notes: 'خلل في المنتج' }, lines, seller, original: { ...doc, total_fils: 6000, pay_mode: 'credit' } });
  assert.ok(ret.includes('<cbc:InvoiceTypeCode name="022">381</cbc:InvoiceTypeCode>'));
  assert.ok(ret.includes('<cac:BillingReference><cac:InvoiceDocumentReference><cbc:ID>SAL-000001</cbc:ID><cbc:UUID>u-1</cbc:UUID><cbc:DocumentDescription>6.000</cbc:DocumentDescription>'));
  assert.ok(ret.includes('<cbc:PaymentMeansCode listID="UN/ECE 4461">10</cbc:PaymentMeansCode><cbc:InstructionNote>خلل في المنتج</cbc:InstructionNote>'));
  assert.ok(ret.includes('<cbc:TaxableAmount currencyID="JO">') && ret.includes('<cbc:BaseQuantity unitCode="C62">1</cbc:BaseQuantity>'));
});

async function start(replies) {
  const sent = [];
  const fetchImpl = async (url, init) => { sent.push({ url, headers: init.headers, body: JSON.parse(init.body) }); const r = replies.shift(); return { ok: r.http === 200, status: r.http, json: async () => r.body }; };
  const db = openDb(':memory:');
  const { server } = createApp(db, { fetchImpl, env: {} });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  const call = async (method, path, body) => { const res = await fetch(base + path, { method, headers: body ? { 'Content-Type': 'application/json' } : undefined, body: body ? JSON.stringify(body) : undefined }); return { status: res.status, body: await res.json() }; };
  await call('POST', '/api/suppliers', { name: 'م' });
  const item = (await call('POST', '/api/items', { name: 'PANADOL', supplier_id: 1, tax_id: 2, cost_fils: 2000, sale_fils: 3000, strips_per_box: 1, pills_per_strip: 1 })).body;
  await call('POST', '/api/purchases', { type: 'purchase', supplier_id: 1, ref_no: 'A', lines: [{ item_id: item.id, qty: '20', cost_fils: 2000, sale_fils: 3000, expiry: '2099-01-01' }] });
  const lot = db.prepare('SELECT id FROM lots').get().id;
  const sale = (extra = {}) => call('POST', '/api/sales', { lines: [{ item_id: item.id, lot_id: lot, qty: '1' }], ...extra });
  return { db, call, sent, sale, close: () => new Promise((r) => server.close(r)) };
}
const OK = (status = 'SUBMITTED') => ({ http: 200, body: { EINV_RESULTS: { status: 'PASS', INFO: [], WARNINGS: [], ERRORS: [] }, EINV_STATUS: status, EINV_QR: 'QRDATA==', EINV_NUM: 'x', EINV_INV_UUID: 'y' } });

test('الإرسال: الترويسات والحالة ورمز QR، وإعادة المحاولة بالرقم نفسه، ومنع تعديل المعتمد', async () => {
  const { db, call, sent, sale, close } = await start([
    { http: 400, body: { EINV_RESULTS: { status: 'ERROR', INFO: [], WARNINGS: [], ERRORS: [{ type: 'ERROR', EINV_CODE: 'x', EINV_MESSAGE: 'Total General Amount is Not Correct' }] }, EINV_STATUS: 'NOT_SUBMITTED', EINV_QR: null } },
    OK(), OK('ALREADY_SUBMITTED'),
  ]);
  try {
    const s = (await sale()).body;
    assert.equal((await call('POST', `/api/jofotara/send/${s.id}`)).status, 400); // الإعدادات ناقصة
    await call('PUT', '/api/jofotara/settings', { client_id: 'cid', secret: 'top-secret', income_source: '16683693', tin: '12345678', name: 'صيدلية عين كارم' });
    const st = (await call('GET', '/api/jofotara/settings')).body;
    assert.equal(st.ready, true);
    assert.equal(st.has_secret, true);
    assert.equal(JSON.stringify(st).includes('top-secret'), false); // المفتاح لا يعود إلى المتصفح
    assert.equal(st.unsent, 1);

    const r1 = (await call('POST', `/api/jofotara/send/${s.id}`)).body;
    assert.equal(r1.ok, false);
    assert.match(r1.error, /Total General Amount/);
    const uuid = db.prepare('SELECT einv_uuid FROM documents WHERE id = ?').get(s.id).einv_uuid;
    const r2 = (await call('POST', `/api/jofotara/send/${s.id}`)).body;
    assert.equal(r2.ok, true);
    assert.equal(r2.qr, 'QRDATA==');
    assert.equal(db.prepare('SELECT einv_uuid FROM documents WHERE id = ?').get(s.id).einv_uuid, uuid);
    assert.equal(sent[1].url, 'https://backend.jofotara.gov.jo/core/invoices/');
    assert.equal(sent[1].headers['Client-Id'], 'cid');
    assert.equal(sent[1].headers['Secret-Key'], 'top-secret');
    const xml = Buffer.from(sent[1].body.invoice, 'base64').toString('utf8');
    assert.ok(xml.includes(`<cbc:UUID>${uuid}</cbc:UUID>`) && xml.includes('<cbc:ID>SAL-000001</cbc:ID>'));
    assert.equal((await call('GET', `/api/documents/${s.id}`)).body.einv_qr, 'QRDATA==');
    assert.equal((await call('DELETE', `/api/documents/${s.id}`)).status, 400);
    assert.equal((await call('GET', `/api/jofotara/log/${s.id}`)).body.length, 2);
    assert.equal((await call('POST', `/api/jofotara/send/${s.id}`)).body.status, 'ALREADY_SUBMITTED');
  } finally { await close(); }
});

test('قواعد الإرسال: زر «إرسال حسب القواعد» يرسل المشمول فقط، وزر الفاتورة يرسلها دائماً، ولا إرسال تلقائي', async () => {
  const { db, call, sent, sale, close } = await start([OK(), OK(), OK()]);
  try {
    await call('PUT', '/api/jofotara/settings', { client_id: 'c', secret: 's', income_source: '1', tin: '2', name: 'ص', methods: ['card', 'credit'], party_mode: 'except', parties: ['أحمد'] });
    const cash = (await sale()).body;
    const card = (await sale({ payments: [{ method: 'card', amount_fils: 3000 }] })).body;
    await sale({ party_name: 'أحمد', payments: [{ method: 'credit', amount_fils: 3000 }] });
    assert.equal(sent.length, 0); // الحفظ لا يرسل شيئاً
    const st = (await call('GET', '/api/jofotara/settings')).body;
    assert.equal(st.unsent, 1);
    assert.equal(st.skipped, 2);
    assert.equal(st.auto, undefined);
    const batch = (await call('POST', '/api/jofotara/send-pending')).body;
    assert.equal(batch.sent, 1);
    assert.equal(db.prepare('SELECT einv_status FROM documents WHERE id = ?').get(card.id).einv_status, 'SUBMITTED');
    assert.equal(db.prepare('SELECT einv_status FROM documents WHERE id = ?').get(cash.id).einv_status, null);
    assert.equal((await call('POST', `/api/jofotara/send/${cash.id}`)).body.ok, true); // زر الفاتورة
    assert.equal(sent.length, 2);
  } finally { await close(); }
});
