// الربط مع نظام الفوترة الوطني الأردني (JoFotara) وفق الدليل التقني للربط، الإصدار 1.5.
// فاتورة المبيعات العامة (388) وفاتورة إرجاعها (381) للمكلف المسجل في الضريبة العامة على المبيعات.
// الفاتورة تُبنى XML بمعيار UBL 2.1 على سطر واحد، تُرمَّز Base64، وتُرسل JSON مع Client-Id و Secret-Key في الترويسة.
import { randomUUID } from 'node:crypto';
import { getSetting, setSetting, tx } from '../db.js';
import { bad, HttpError, notFound, intParam, readJson } from '../http.js';
import { currentUserName } from '../context.js';

const API_URL = 'https://backend.jofotara.gov.jo/core/invoices/';
const KEYS = ['jofotara_client_id', 'jofotara_secret', 'jofotara_income_source', 'jofotara_tin', 'jofotara_name', 'jofotara_zero_category', 'jofotara_auto'];
const esc = (v) => String(v ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/[\r\n\t]+/g, ' ').trim();
// مبلغ بالدينار حتى 9 خانات عشرية بلا أصفار زائدة، وبثلاث خانات على الأقل.
const dec = (n) => {
  const s = (Math.round(n * 1e9) / 1e9).toFixed(9).replace(/0+$/, '');
  const [a, b = ''] = s.split('.');
  return `${a}.${b.padEnd(3, '0')}`;
};
const amount = (tag, n) => `<cbc:${tag} currencyID="JO">${dec(n)}</cbc:${tag}>`;

// يحسب سطور الفاتورة بدقة 9 خانات من المبلغ الذي دفعه الزبون (شامل الضريبة) حتى تنطبق معادلات النظام تماماً.
export function einvLines(lines, zeroCategory = 'Z') {
  return lines.map((l, i) => {
    const perBox = Math.max(1, l.strips_per_box) * Math.max(1, l.pills_per_strip);
    const qty = l.qty_base / perBox;
    const rate = Number(l.tax_pct) || 0;
    const total = l.total_fils / 1000;
    const net = total / (1 + rate / 100);
    const tax = net * (rate / 100);
    return { id: i + 1, name: l.item_name, qty, rate, category: rate > 0 ? 'S' : zeroCategory, net, tax, total: net + tax, price: net / qty };
  });
}

// يبني ملف XML للفاتورة (388) أو لفاتورة الإرجاع (381). original: الفاتورة الأصلية للإرجاع.
export function buildInvoiceXml({ doc, lines, seller, original = null }) {
  const isReturn = doc.type === 'sale_return';
  const credit = (original || doc).pay_mode === 'credit' || (original || doc).insurance_fils > 0;
  const typeName = `0${credit ? 2 : 1}2`; // محلية + نقدي/ذمم + ضريبة عامة
  const buyer = esc(doc.party_name || (credit ? 'عميل ذمم' : 'عميل نقدي'));
  const sum = (k) => lines.reduce((s, l) => s + l[k], 0);
  const lineXml = lines.map((l) =>
    `<cac:InvoiceLine><cbc:ID>${l.id}</cbc:ID><cbc:InvoicedQuantity unitCode="PCE">${dec(l.qty)}</cbc:InvoicedQuantity>${amount('LineExtensionAmount', l.net)}` +
    `<cac:TaxTotal>${amount('TaxAmount', l.tax)}${amount('RoundingAmount', l.total)}<cac:TaxSubtotal>${isReturn ? amount('TaxableAmount', l.net) : ''}${amount('TaxAmount', l.tax)}` +
    `<cac:TaxCategory><cbc:ID schemeAgencyID="6" schemeID="UN/ECE 5305">${l.category}</cbc:ID><cbc:Percent>${Number(l.rate)}</cbc:Percent>` +
    `<cac:TaxScheme><cbc:ID schemeAgencyID="6" schemeID="UN/ECE 5153">VAT</cbc:ID></cac:TaxScheme></cac:TaxCategory></cac:TaxSubtotal></cac:TaxTotal>` +
    `<cac:Item><cbc:Name>${esc(l.name)}</cbc:Name></cac:Item>` +
    `<cac:Price>${amount('PriceAmount', l.price)}${isReturn ? '<cbc:BaseQuantity unitCode="C62">1</cbc:BaseQuantity>' : ''}` +
    `<cac:AllowanceCharge><cbc:ChargeIndicator>false</cbc:ChargeIndicator><cbc:AllowanceChargeReason>DISCOUNT</cbc:AllowanceChargeReason>${amount('Amount', 0)}</cac:AllowanceCharge></cac:Price></cac:InvoiceLine>`).join('');
  return '<?xml version="1.0" encoding="UTF-8"?>' +
    '<Invoice xmlns="urn:oasis:names:specification:ubl:schema:xsd:Invoice-2" xmlns:cac="urn:oasis:names:specification:ubl:schema:xsd:CommonAggregateComponents-2" xmlns:cbc="urn:oasis:names:specification:ubl:schema:xsd:CommonBasicComponents-2" xmlns:ext="urn:oasis:names:specification:ubl:schema:xsd:CommonExtensionComponents-2">' +
    `<cbc:ProfileID>reporting:1.0</cbc:ProfileID><cbc:ID>${esc(doc.number)}</cbc:ID><cbc:UUID>${doc.einv_uuid}</cbc:UUID><cbc:IssueDate>${doc.doc_date}</cbc:IssueDate>` +
    `<cbc:InvoiceTypeCode name="${typeName}">${isReturn ? 381 : 388}</cbc:InvoiceTypeCode>` +
    (isReturn ? '' : `<cbc:Note>${esc(doc.notes || '')}</cbc:Note>`) +
    '<cbc:DocumentCurrencyCode>JOD</cbc:DocumentCurrencyCode><cbc:TaxCurrencyCode>JOD</cbc:TaxCurrencyCode>' +
    (isReturn ? `<cac:BillingReference><cac:InvoiceDocumentReference><cbc:ID>${esc(original.number)}</cbc:ID><cbc:UUID>${original.einv_uuid}</cbc:UUID><cbc:DocumentDescription>${dec(original.total_fils / 1000)}</cbc:DocumentDescription></cac:InvoiceDocumentReference></cac:BillingReference>` : '') +
    `<cac:AdditionalDocumentReference><cbc:ID>ICV</cbc:ID><cbc:UUID>${doc.einv_icv}</cbc:UUID></cac:AdditionalDocumentReference>` +
    `<cac:AccountingSupplierParty><cac:Party><cac:PostalAddress><cac:Country><cbc:IdentificationCode>JO</cbc:IdentificationCode></cac:Country></cac:PostalAddress>` +
    `<cac:PartyTaxScheme><cbc:CompanyID>${esc(seller.tin)}</cbc:CompanyID><cac:TaxScheme><cbc:ID>VAT</cbc:ID></cac:TaxScheme></cac:PartyTaxScheme>` +
    `<cac:PartyLegalEntity><cbc:RegistrationName>${esc(seller.name)}</cbc:RegistrationName></cac:PartyLegalEntity></cac:Party></cac:AccountingSupplierParty>` +
    `<cac:AccountingCustomerParty><cac:Party><cac:PostalAddress><cac:Country><cbc:IdentificationCode>JO</cbc:IdentificationCode></cac:Country></cac:PostalAddress>` +
    `<cac:PartyTaxScheme><cac:TaxScheme><cbc:ID>VAT</cbc:ID></cac:TaxScheme></cac:PartyTaxScheme><cac:PartyLegalEntity><cbc:RegistrationName>${buyer}</cbc:RegistrationName></cac:PartyLegalEntity></cac:Party></cac:AccountingCustomerParty>` +
    `<cac:SellerSupplierParty><cac:Party><cac:PartyIdentification><cbc:ID>${esc(seller.incomeSource)}</cbc:ID></cac:PartyIdentification></cac:Party></cac:SellerSupplierParty>` +
    (isReturn ? `<cac:PaymentMeans><cbc:PaymentMeansCode listID="UN/ECE 4461">10</cbc:PaymentMeansCode><cbc:InstructionNote>${esc(doc.notes || 'مرتجع من الزبون')}</cbc:InstructionNote></cac:PaymentMeans>` : '') +
    `<cac:AllowanceCharge><cbc:ChargeIndicator>false</cbc:ChargeIndicator><cbc:AllowanceChargeReason>discount</cbc:AllowanceChargeReason>${amount('Amount', 0)}</cac:AllowanceCharge>` +
    `<cac:TaxTotal>${amount('TaxAmount', sum('tax'))}</cac:TaxTotal>` +
    `<cac:LegalMonetaryTotal>${amount('TaxExclusiveAmount', sum('net'))}${amount('TaxInclusiveAmount', sum('total'))}${amount('AllowanceTotalAmount', 0)}${amount('PayableAmount', sum('total'))}</cac:LegalMonetaryTotal>` +
    lineXml + '</Invoice>';
}

export function registerJofotara(router, db, opts = {}) {
  const one = (sql, ...a) => db.prepare(sql).get(...a);
  const all = (sql, ...a) => db.prepare(sql).all(...a);
  const cfg = () => ({
    clientId: getSetting(db, 'jofotara_client_id', ''), secret: getSetting(db, 'jofotara_secret', ''), incomeSource: getSetting(db, 'jofotara_income_source', ''),
    tin: getSetting(db, 'jofotara_tin', ''), name: getSetting(db, 'jofotara_name', '') || getSetting(db, 'pharmacy_name', ''),
    zeroCategory: getSetting(db, 'jofotara_zero_category', 'Z') === 'O' ? 'O' : 'Z', auto: getSetting(db, 'jofotara_auto', '0') === '1',
  });
  const UNSENT = "type IN ('sale','sale_return') AND status = 'posted' AND legacy = 0 AND (einv_status IS NULL OR einv_status = 'NOT_SUBMITTED')";
  // قواعد الإرسال: أي طرق دفع تُرسل، وأي حسابات تُستثنى أو تُقصر عليها.
  const METHODS = ['cash', 'card', 'cliq', 'wallet', 'credit', 'insurance'];
  const rules = () => {
    let methods = METHODS;
    let parties = [];
    try { const m = JSON.parse(getSetting(db, 'jofotara_methods', 'null')); if (Array.isArray(m)) methods = m.filter((x) => METHODS.includes(x)); } catch { /* الافتراضي */ }
    try { const p = JSON.parse(getSetting(db, 'jofotara_parties', '[]')); if (Array.isArray(p)) parties = p.map((x) => String(x).trim().toLowerCase()).filter(Boolean); } catch { /* فارغ */ }
    const mode = ['except', 'only'].includes(getSetting(db, 'jofotara_party_mode', 'all')) ? getSetting(db, 'jofotara_party_mode', 'all') : 'all';
    return { methods, parties, mode };
  };
  // هل تنطبق قواعد الإرسال على المستند؟ يعيد سبب الاستثناء أو null.
  function skipReason(doc, r = rules()) {
    const used = db.prepare('SELECT DISTINCT method FROM document_payments WHERE document_id = ?').all(doc.id).map((x) => x.method);
    const methods = used.length ? used : [doc.pay_mode];
    if (!methods.some((m) => r.methods.includes(m))) return 'طريقة الدفع مستثناة من الإرسال';
    const party = String(doc.party_name || '').trim().toLowerCase();
    if (r.mode === 'except' && party && r.parties.includes(party)) return 'الحساب مستثنى من الإرسال';
    if (r.mode === 'only' && !r.parties.includes(party)) return 'الإرسال مقصور على حسابات محددة ليس هذا منها';
    return null;
  }
  const pending = (limit = 100000) => all(`SELECT id, type, pay_mode, party_name FROM documents WHERE ${UNSENT} ORDER BY CASE type WHEN 'sale' THEN 0 ELSE 1 END, id LIMIT ?`, limit);
  const eligible = () => { const r = rules(); return pending().filter((d) => !skipReason(d, r)); };
  const ready = (c) => !!(c.clientId && c.secret && c.incomeSource && c.tin && c.name);

  // الإعدادات. المفتاح السري لا يُعاد إلى المتصفح أبداً: يُعرض فقط هل هو محفوظ.
  router.get('/api/jofotara/settings', () => {
    const c = cfg();
    return {
      client_id: c.clientId, has_secret: !!c.secret, income_source: c.incomeSource, tin: c.tin, name: c.name, zero_category: c.zeroCategory, auto: c.auto, ready: ready(c),
      methods: rules().methods, party_mode: rules().mode, parties: JSON.parse(getSetting(db, 'jofotara_parties', '[]') || '[]'),
      unsent: eligible().length, skipped: pending().length - eligible().length,
      rejected: one("SELECT COUNT(*) AS n FROM documents WHERE einv_status = 'NOT_SUBMITTED' AND status = 'posted'").n,
      sent: one("SELECT COUNT(*) AS n FROM documents WHERE einv_status IN ('SUBMITTED','ALREADY_SUBMITTED')").n,
    };
  });

  router.put('/api/jofotara/settings', async ({ req }) => {
    const b = await readJson(req);
    const clean = (v, max = 200) => String(v ?? '').trim().slice(0, max);
    if (b.client_id !== undefined) setSetting(db, 'jofotara_client_id', clean(b.client_id));
    // حقل المفتاح الفارغ يعني «أبقِ المحفوظ».
    if (clean(b.secret, 4000)) setSetting(db, 'jofotara_secret', clean(b.secret, 4000));
    if (b.clear_secret) setSetting(db, 'jofotara_secret', '');
    if (b.income_source !== undefined) {
      if (b.income_source && !/^\d+$/.test(clean(b.income_source))) throw bad('تسلسل مصدر الدخل أرقام فقط', 'income_source');
      setSetting(db, 'jofotara_income_source', clean(b.income_source));
    }
    if (b.tin !== undefined) {
      if (b.tin && !/^\d+$/.test(clean(b.tin))) throw bad('الرقم الضريبي أرقام فقط', 'tin');
      setSetting(db, 'jofotara_tin', clean(b.tin));
    }
    if (b.name !== undefined) setSetting(db, 'jofotara_name', clean(b.name));
    if (b.zero_category !== undefined) setSetting(db, 'jofotara_zero_category', b.zero_category === 'O' ? 'O' : 'Z');
    if (b.auto !== undefined) setSetting(db, 'jofotara_auto', b.auto ? '1' : '0');
    if (Array.isArray(b.methods)) setSetting(db, 'jofotara_methods', JSON.stringify(b.methods.filter((m) => METHODS.includes(m))));
    if (b.party_mode !== undefined) setSetting(db, 'jofotara_party_mode', ['except', 'only'].includes(b.party_mode) ? b.party_mode : 'all');
    if (Array.isArray(b.parties)) setSetting(db, 'jofotara_parties', JSON.stringify([...new Set(b.parties.map((x) => String(x).trim()).filter(Boolean))].slice(0, 500)));
    return { ok: true };
  });

  // يجهّز المستند (UUID والعداد) ويبني XML.
  function prepare(docId) {
    const c = cfg();
    if (!ready(c)) throw bad('أكمل بيانات الربط مع نظام الفوترة في التعريفات: رقم المستخدم، المفتاح السري، تسلسل مصدر الدخل، الرقم الضريبي، والاسم المسجل.');
    let doc = one('SELECT * FROM documents WHERE id = ?', docId);
    if (!doc || doc.status !== 'posted') throw notFound('المستند غير موجود');
    if (!['sale', 'sale_return'].includes(doc.type)) throw bad('يُرسل إلى الفوترة فاتورة المبيعات ومرتجعها فقط.');
    if (doc.legacy) throw bad('فواتير الأرشيف أُرسلت من البرنامج القديم ولا تُرسل ثانية.');
    let original = null;
    if (doc.type === 'sale_return') {
      original = doc.source_document_id ? one('SELECT * FROM documents WHERE id = ?', doc.source_document_id) : null;
      if (!original) throw bad('المرتجع الحر غير مرتبط بفاتورة، ونظام الفوترة يشترط رقم الفاتورة الأصلية. اربط المرتجع بفاتورته.');
      if (!['SUBMITTED', 'ALREADY_SUBMITTED'].includes(original.einv_status)) throw bad(`أرسل الفاتورة الأصلية ${original.number} إلى الفوترة أولاً.`);
    }
    if (!doc.einv_uuid) {
      tx(db, () => {
        const icv = Number(getSetting(db, 'seq_einv', '0')) + 1;
        setSetting(db, 'seq_einv', icv);
        db.prepare('UPDATE documents SET einv_uuid = ?, einv_icv = ? WHERE id = ?').run(randomUUID(), icv, docId);
      });
      doc = one('SELECT * FROM documents WHERE id = ?', docId);
    }
    const rows = all('SELECT l.*, i.name AS item_name, i.strips_per_box, i.pills_per_strip FROM document_lines l JOIN items i ON i.id = l.item_id WHERE l.document_id = ? ORDER BY l.line_no', docId);
    const lines = einvLines(rows.filter((r) => r.qty_base > 0 && r.total_fils > 0), c.zeroCategory);
    if (!lines.length) throw bad('الفاتورة بلا سطور ذات قيمة.');
    return { c, doc, xml: buildInvoiceXml({ doc, lines, seller: c, original }) };
  }

  async function send(docId) {
    const { c, doc, xml } = prepare(docId);
    const log = (http, status, message) => db.prepare('INSERT INTO einv_log (document_id, http_status, status, message, user_name) VALUES (?, ?, ?, ?, ?)').run(docId, http, status, String(message || '').slice(0, 2000), currentUserName());
    let res;
    let data = {};
    try {
      res = await (opts.fetchImpl || fetch)(API_URL, {
        method: 'POST', headers: { 'Content-Type': 'application/json', 'Client-Id': c.clientId, 'Secret-Key': c.secret },
        body: JSON.stringify({ invoice: Buffer.from(xml, 'utf8').toString('base64') }), signal: AbortSignal.timeout(45000),
      });
      data = await res.json().catch(() => ({}));
    } catch {
      // انقطاع أو مهلة: يبقى UUID نفسه لإعادة المحاولة دون تكرار الفاتورة.
      log(null, 'TIMEOUT', 'تعذر الاتصال بنظام الفوترة');
      throw new HttpError(502, 'تعذر الاتصال بنظام الفوترة الوطني. الفاتورة محفوظة وتُعاد المحاولة بالرقم نفسه.');
    }
    const status = data.EINV_STATUS || 'NOT_SUBMITTED';
    const errors = [...(data.EINV_RESULTS?.ERRORS || [])].map((e) => e.EINV_MESSAGE).filter(Boolean);
    const HINT = { 403: 'رقم المستخدم أو المفتاح السري غير صحيح.', 401: 'رقم المستخدم أو المفتاح السري غير صحيح أو غير مفعّل.', 500: 'راجع الرقم الضريبي وتسلسل مصدر الدخل، ثم رقم المستخدم والمفتاح السري، ونسب الضريبة.', 504: 'نظام الفوترة لا يستجيب الآن. حاول لاحقاً.' };
    const ok = ['SUBMITTED', 'ALREADY_SUBMITTED'].includes(status) && !!data.EINV_QR;
    const message = ok ? '' : [HINT[res.status], ...errors, data.EINV_MESSAGE].filter(Boolean).join(' | ') || `رد غير متوقع من نظام الفوترة (${res.status})`;
    db.prepare("UPDATE documents SET einv_status = ?, einv_qr = COALESCE(?, einv_qr), einv_error = ?, einv_sent_at = datetime('now') WHERE id = ?").run(ok ? status : 'NOT_SUBMITTED', ok ? data.EINV_QR : null, ok ? null : message, docId);
    log(res.status, status, ok ? 'OK' : message);
    return { ok, id: docId, number: doc.number, status: ok ? status : 'NOT_SUBMITTED', qr: ok ? data.EINV_QR : null, error: ok ? null : message, http_status: res.status };
  }

  // إرسال فاتورة واحدة. الإرسال اليدوي يتجاوز قواعد الاستثناء عمداً (force)، والتلقائي يحترمها.
  router.post('/api/jofotara/send/:id', ({ params, query }) => {
    const id = intParam(params.id);
    if (query.get('auto') === '1') {
      if (!cfg().auto) return { ok: false, skipped: true, reason: 'الإرسال التلقائي غير مفعّل' };
      const doc = one('SELECT id, pay_mode, party_name FROM documents WHERE id = ?', id);
      const reason = doc && skipReason(doc);
      if (reason) return { ok: false, skipped: true, reason };
    }
    return send(id);
  });

  // معاينة ملف XML قبل الإرسال (للتدقيق مع المحاسب أو الدعم الفني).
  router.get('/api/jofotara/xml/:id', ({ params }) => ({ xml: prepare(intParam(params.id)).xml }));

  // إرسال غير المرسل: الفواتير أولاً ثم المرتجعات، بالترتيب، حتى 50 في المرة.
  router.post('/api/jofotara/send-pending', async () => {
    const ids = eligible().slice(0, 50).map((r) => r.id);
    const results = [];
    for (const id of ids) {
      try {
        results.push(await send(id));
      } catch (err) {
        results.push({ ok: false, id, error: err.message });
        if (err.status === 502 || err.status === 400) break; // انقطاع أو إعدادات ناقصة: لا فائدة من المتابعة
      }
    }
    return { tried: results.length, sent: results.filter((r) => r.ok).length, failed: results.filter((r) => !r.ok).slice(0, 10), remaining: eligible().length };
  });

  router.get('/api/jofotara/log/:id', ({ params }) => all("SELECT datetime(at, 'localtime') AS at, http_status, status, message, user_name FROM einv_log WHERE document_id = ? ORDER BY id DESC LIMIT 20", intParam(params.id)));
}
