// استيراد كامل من النسخة الاحتياطية لـ Smart Pharmacy: المواد والباركودات والأسماء العلمية والموردون
// والأرصدة كتشغيلات، وكل مستندات البرنامج القديم كأرشيف للعرض والتقارير.
import { audit, setSetting, tx } from '../db.js';
import { readOracleDump } from './oradump.js';
import { PREFIX } from '../routes/documents.js';
import { stockText } from '../routes/items.js';

const TABLES = [
  'ITEMS', 'ITEMCODE', 'GENERICS', 'ACCOUNTS', 'ACCOUNTDETAILS', 'USERS',
  'S_INVOICES', 'SALE', 'P_INVOICES', 'PURCHASE', 'I_INVOICES', 'INPUT',
  'O_INVOICES', 'OUTPUT', 'RS_INVOICES', 'RSALES', 'RP_INVOICES', 'RPURCHASE', 'PAYMENT', 'RECEIPT', 'JSONRESPONSE',
];

// [النوع في النظام الجديد، جدول الرؤوس، جدول السطور، أثر الكمية على المخزون]
const DOCS = [
  ['purchase', 'P_INVOICES', 'PURCHASE', 1],
  ['stock_in', 'I_INVOICES', 'INPUT', 1],
  ['sale_return', 'RS_INVOICES', 'RSALES', 1],
  ['sale', 'S_INVOICES', 'SALE', -1],
  ['stock_out', 'O_INVOICES', 'OUTPUT', -1],
  ['purchase_return', 'RP_INVOICES', 'RPURCHASE', -1],
];
const PAY = { 0: 'cash', 1: 'credit', 2: 'card' };

const fils = (v) => Math.round((Number(v) || 0) * 1000);
const clean = (v) => (v === null || v === undefined ? '' : String(v).trim());
const day = (v) => (v ? String(v).slice(0, 10) : null);

// أرصدة الموردين والعملاء كما هي في Smart لحظة النسخة، محسوبة من حركاته:
// المورد = مشتريات آجلة − مرتجعات آجلة − سندات صرف (+ رصيده الافتتاحي). العميل = مبيعات ذمم − مرتجعات ذمم − سندات قبض.
// (تطابق كشف الأرصدة في Smart نفسه لكل الحسابات التي لم تتحرك بعد آخر تشغيل له.)
const BALANCE_TABLES = ['ACCOUNTS', 'P_INVOICES', 'I_INVOICES', 'RP_INVOICES', 'S_INVOICES', 'RS_INVOICES', 'PAYMENT', 'RECEIPT'];
function balancesFrom(rows) {
  const accounts = new Map(rows('ACCOUNTS').map((a) => [a.ORDERNO, a]));
  const bal = new Map();
  const add = (id, v) => { if (accounts.has(id) && v) bal.set(id, (bal.get(id) || 0) + v); };
  let asOf = '';
  const credit = (table, sign) => {
    for (const r of rows(table)) {
      if (day(r.INVOICEDATE) > asOf) asOf = day(r.INVOICEDATE);
      if (Number(r.PAYMODE) === 1) add(r.ACCOUNTORDERS, sign * fils(r.NETTOTAL));
    }
  };
  // الحساب الواحد إما مورد (نوع 4) أو عميل: الإشارة الموجبة = ما علينا للمورد، أو ما لنا على العميل.
  credit('P_INVOICES', 1); credit('I_INVOICES', 1); credit('RP_INVOICES', -1);
  credit('S_INVOICES', 1); credit('RS_INVOICES', -1);
  for (const r of rows('PAYMENT')) add(r.ACCOUNTORDERS, -fils(r.AMOUNT));
  for (const r of rows('RECEIPT')) add(r.ACCOUNTORDERS, -fils(r.AMOUNT));
  for (const a of accounts.values()) {
    const init = fils(a.INITCREDIT) - fils(a.INITDEBIT);
    if (init) add(a.ORDERNO, Number(a.ACCOUNTTYPE) === 4 ? init : -init);
  }
  const out = { suppliers: [], customers: [], as_of: asOf || new Date().toISOString().slice(0, 10) };
  for (const [id, amount] of bal) {
    const a = accounts.get(id);
    const name = clean(a.ACCOUNTNAME);
    if (!name || !amount) continue;
    (Number(a.ACCOUNTTYPE) === 4 ? out.suppliers : out.customers).push({ name, amount_fils: amount });
  }
  const byAmount = (x, y) => Math.abs(y.amount_fils) - Math.abs(x.amount_fils);
  out.suppliers.sort(byAmount); out.customers.sort(byAmount);
  out.suppliers_total_fils = out.suppliers.reduce((s, r) => s + r.amount_fils, 0);
  out.customers_total_fils = out.customers.reduce((s, r) => s + r.amount_fils, 0);
  return out;
}

export function prepareSmartBalances(buffer) {
  const t = readOracleDump(buffer, BALANCE_TABLES);
  if (!t.has('ACCOUNTS') || !t.has('P_INVOICES')) throw new Error('النسخة الاحتياطية لا تحتوي جداول الحسابات. تأكد أنها نسخة Smart Pharmacy.');
  return balancesFrom((name) => t.get(name) || []);
}

// يكتب الأرصدة أرصدةً افتتاحية. المورد غير المعرَّف يُضاف. يستبدل أي رصيد افتتاحي سابق للحساب نفسه.
export function applySmartBalances(db, balances) {
  const supplierId = (name) => {
    const row = db.prepare('SELECT id FROM suppliers WHERE name = ? COLLATE NOCASE').get(name);
    return row ? row.id : Number(db.prepare('INSERT INTO suppliers (name) VALUES (?)').run(name).lastInsertRowid);
  };
  for (const s of balances.suppliers) {
    const id = supplierId(s.name);
    db.prepare("DELETE FROM account_openings WHERE kind = 'supplier' AND supplier_id = ?").run(id);
    db.prepare("INSERT INTO account_openings (kind, supplier_id, amount_fils, as_of) VALUES ('supplier', ?, ?, ?)").run(id, s.amount_fils, balances.as_of);
  }
  for (const c of balances.customers) {
    db.prepare("DELETE FROM account_openings WHERE kind = 'customer' AND party_name = ?").run(c.name);
    db.prepare("INSERT INTO account_openings (kind, party_name, amount_fils, as_of) VALUES ('customer', ?, ?, ?)").run(c.name, c.amount_fils, balances.as_of);
  }
  return { suppliers: balances.suppliers.length, customers: balances.customers.length };
}

// يحلل النسخة ويجهّز كل ما سيُستورد، بلا لمس قاعدة البيانات.
export function prepareSmartDump(buffer) {
  const t = readOracleDump(buffer, TABLES);
  for (const name of ['ITEMS', 'S_INVOICES', 'P_INVOICES']) {
    if (!t.has(name)) throw new Error(`النسخة الاحتياطية لا تحتوي الجدول ${name}. تأكد أنها نسخة Smart Pharmacy.`);
  }
  const rows = (name) => t.get(name) || [];
  const generics = new Map(rows('GENERICS').map((g) => [g.ORDERNO, clean(g.GENERICNAME)]));
  const accounts = new Map(rows('ACCOUNTS').map((a) => [a.ORDERNO, clean(a.ACCOUNTNAME)]));
  // حسابات شركات التأمين (النوع 7): فاتورتها ذمم على الشركة، واسم المريض يُحفظ في الملاحظات.
  // ما رحّله Smart إلى نظام الفوترة الوطني (جدول ردود الفوترة): يُعلَّم مرحَّلاً حتى لا يُرسل ثانية.
  const submitted = new Map(rows('JSONRESPONSE').filter((r) => (clean(r.INVSTATE) === 'SUBMITTED' || clean(r.QRCODE)) && r.INVORDERS).map((r) => [String(r.INVORDERS), clean(r.QRCODE) || null]));
  // الأيام التي رحّلها Smart مجمّعة (النوع 3: صافي مبيعات اليوم كفاتورة واحدة): كل مبيعات ومرتجعات ذلك اليوم تُعدّ مرحَّلة.
  const submittedDays = new Set(rows('JSONRESPONSE').filter((r) => Number(r.INVTYPE) === 3 && /SUBMITTED/.test(clean(r.INVSTATE)) && r.INVOICEDATE).map((r) => day(r.INVOICEDATE)));
  const insurers = new Set(rows('ACCOUNTS').filter((a) => Number(a.ACCOUNTTYPE) === 7).map((a) => a.ORDERNO));
  const users = new Map(rows('USERS').map((u) => [u.ORDERNO, clean(u.USERNAME)]));

  // ---- المواد
  const usedCodes = new Set();
  const items = rows('ITEMS').map((r) => {
    let code = clean(r.CODE);
    if (!code || usedCodes.has(code)) code = `SP${r.ORDERNO}`; // بلا رمز أو رمز مكرر في القديم
    usedCodes.add(code);
    const perBox = Math.max(1, Math.round(Number(r.SOCHET) || 1));
    const sale = fils(r.SALEPRICE);
    const offer = fils(r.OFFERPRICE);
    return {
      old: r.ORDERNO, code, name: clean(r.ITEMNAME) || code,
      scientific: generics.get(r.GENERICORDERS) || null,
      supplier: accounts.get(r.ACCOUNTORDERS2) || accounts.get(r.ACCOUNTORDERS1) || null,
      shelf: [clean(r.LOCATION), r.SHELF ? String(r.SHELF) : ''].filter(Boolean).join('/') || null,
      tax_pct: Number(r.TAX) || 0,
      cost_fils: fils(r.COSTPRICE), avg_cost_fils: fils(r.AVGCOST) || fils(r.COSTPRICE), sale_fils: sale,
      per_box: perBox,
      unit_fils: perBox > 1 ? fils(r.SALEPRICE2) || Math.max(1, Math.round(sale / perBox)) : null,
      reorder_level: Math.max(0, Number(r.ORDERLEVEL) || 0),
      has_expiry: r.HAVEEXPIR ? 1 : 0, is_discountable: r.DISCINCLUDE === 0 ? 0 : 1,
      is_active: r.ITEMACTIVE === 0 ? 0 : 1, is_service: r.ITEMSERVICE ? 1 : 0,
      commission_pct: r.HAVECOMM ? Math.min(100, Math.max(0, Number(r.COMM) || 0)) : 0,
      offer: offer > 0 && r.STARTOFFER > '1990' && r.ENDOFFER > '1990' ? { fils: offer, from: day(r.STARTOFFER), to: day(r.ENDOFFER) } : null,
      notes: clean(r.NOTES) || null,
      qty_base: Math.max(0, Math.round(Number(r.QTY1) || 0)),
    };
  });
  const byOld = new Map(items.map((i) => [i.old, i]));

  // ---- الباركودات الإضافية
  const usedBarcodes = new Set(usedCodes);
  const barcodes = [];
  for (const c of rows('ITEMCODE')) {
    const code = clean(c.ITEMCODE);
    const item = byOld.get(c.ITEMORDERS);
    if (!code || !item || usedBarcodes.has(code)) continue;
    usedBarcodes.add(code);
    barcodes.push({ item, code });
  }

  // ---- المستندات، ومعها رصيد كل (مادة، تاريخ انتهاء) لبناء التشغيلات
  const documents = [];
  const perExpiry = new Map(); // old item -> Map(expiry -> { qty, sale })
  for (const [type, headTable, lineTable, sign] of DOCS) {
    const linesByDoc = new Map();
    for (const l of rows(lineTable)) {
      if (!linesByDoc.has(l.INVOICEORDERS)) linesByDoc.set(l.INVOICEORDERS, []);
      linesByDoc.get(l.INVOICEORDERS).push(l);
    }
    const heads = [...rows(headTable)].sort((a, b) => (a.INVOICEDATE || '').localeCompare(b.INVOICEDATE || '') || a.AUTONO - b.AUTONO);
    for (const head of heads) {
      const isSaleSide = type === 'sale' || type === 'sale_return';
      const lines = (linesByDoc.get(head.ORDERS) || []).sort((a, b) => (a.RECNO || 0) - (b.RECNO || 0)).map((l) => {
        const item = byOld.get(l.ITEMORDERS);
        if (!item) return null;
        const qty = Math.round(Number(l.QTY) || 0); // الكمية في القديم بأصغر وحدة
        const bonus = isSaleSide || type === 'stock_out' ? 0 : Math.round(Number(l.BONUS) || 0);
        const expiry = day(l.EXPIRYDATE);
        if (!perExpiry.has(item.old)) perExpiry.set(item.old, new Map());
        const slot = perExpiry.get(item.old);
        const lot = slot.get(expiry) || { qty: 0, sale: null };
        lot.qty += sign * (qty + bonus);
        if (sign > 0 && fils(l.SALEPRICE) > 0) lot.sale = fils(l.SALEPRICE);
        slot.set(expiry, lot);
        const total = fils(l.TOTAL);
        return {
          item, expiry, qty_base: qty, bonus_base: bonus,
          price_fils: isSaleSide ? fils(l.SALEPRICE) : fils(l.COSTPRICE),
          unit_price_fils: isSaleSide && l.SOCHETPRICE ? fils(l.SOCHETPRICE) : null,
          sale_fils: isSaleSide ? null : fils(l.SALEPRICE),
          discount_pct: parseFloat(clean(l.DISCOUNT)) || 0,
          tax_pct: Number(l.TAX) || 0, tax_fils: fils(l.TAXAMOUNT), total_fils: total,
          // كلفة المبيعات كما في كشف أرباح Smart: متوسط الكلفة المسجل على السطر × الكمية.
          // مرتجع المبيعات في Smart يُكتب متوسط كلفته بسعر البيع (خلل معروف)، فتؤخذ كلفته من سعر الكلفة حتى يُخصم ربحه فعلاً.
          cost_fils: isSaleSide ? Math.round((fils(type === 'sale_return' ? (l.COSTPRICE || l.AVGCOST) : (l.AVGCOST || l.COSTPRICE)) * qty) / item.per_box) : 0,
        };
      }).filter(Boolean);
      const lineSum = lines.reduce((s, l) => s + l.total_fils, 0);
      const total = fils(head.NETTOTAL);
      const tax = fils(head.NETTAX);
      const name = clean(head.ACCOUNTSNAME) || accounts.get(head.ACCOUNTORDERS) || '';
      documents.push({
        type, seq: head.AUTONO || 0, old_no: head.ORDERNO, legacy_ref: head.ORDERS,
        einv: isSaleSide && submitted.has(String(head.ORDERS)) ? { qr: submitted.get(String(head.ORDERS)) } : isSaleSide && submittedDays.has(day(head.INVOICEDATE)) ? { qr: null } : null,
        doc_date: day(head.INVOICEDATE), doc_time: clean(head.INVTIME) || null,
        supplier: isSaleSide ? null : name || null,
        party_name: isSaleSide ? (insurers.has(head.ACCOUNTORDERS) ? accounts.get(head.ACCOUNTORDERS) || name : clean(head.PATIENTNAME) || name) || null : null,
        ref_no: isSaleSide ? null : head.INVOICENO ? String(head.INVOICENO) : null,
        pay_mode: PAY[head.PAYMODE] || 'cash',
        // خصم الفاتورة كما سجله Smart (INVDISCAMOUNT)؛ السالب إضافة على الفاتورة. الفرق الباقي عن المدفوع تحمّل تأمين وليس خصماً.
        gross_fils: lineSum, invoice_discount_fils: isSaleSide ? (head.INVDISCAMOUNT === undefined || head.INVDISCAMOUNT === null ? Math.max(0, lineSum - total) : Math.min(lineSum, fils(head.INVDISCAMOUNT))) : fils(head.DISCOUNTAMOUNT),
        net_fils: total - tax, tax_fils: tax, total_fils: total,
        cost_fils: lines.reduce((s, l) => s + l.cost_fils, 0),
        notes: [clean(head.NOTES), isSaleSide && clean(head.PATIENTNAME) ? `المريض: ${clean(head.PATIENTNAME)}` : ''].filter(Boolean).join(' · ') || null, user_name: users.get(head.USERORDERS) || null, lines,
      });
    }
  }

  // ---- التشغيلات: رصيد كل تاريخ انتهاء إن طابق مجموعه رصيد المادة، وإلا تشغيلة واحدة بالرصيد كله.
  const lots = [];
  let exactLots = 0;
  let fallbackLots = 0;
  for (const item of items) {
    if (item.qty_base <= 0) continue;
    const slots = [...(perExpiry.get(item.old) || new Map())].filter(([, v]) => v.qty > 0).sort((a, b) => (a[0] || '9').localeCompare(b[0] || '9'));
    const sum = slots.reduce((s, [, v]) => s + v.qty, 0);
    if (slots.length && sum === item.qty_base) {
      exactLots++;
      for (const [expiry, v] of slots) lots.push({ item, expiry, qty_base: v.qty, sale_fils: v.sale || item.sale_fils });
    } else {
      fallbackLots++;
      lots.push({ item, expiry: slots.length ? slots[slots.length - 1][0] : null, qty_base: item.qty_base, sale_fils: item.sale_fils });
    }
  }

  const count = (type) => documents.filter((d) => d.type === type).length;
  const sumOf = (type) => documents.filter((d) => d.type === type).reduce((s, d) => s + d.total_fils, 0);
  const balances = balancesFrom(rows);
  // تعريف الحسابات: الحقول اللازمة فقط. كلمات السر والأرقام الوطنية لا تُقرأ.
  const pick = (row, keys) => Object.fromEntries(keys.map((k) => [k, row[k]]));
  const partyAccounts = rows('ACCOUNTS').map((a) => pick(a, ['ORDERNO', 'ACCOUNTNAME', 'ENGACCOUNTNAME', 'ACCOUNTTYPE', 'PARENTORDERS', 'CODE', 'ACCOUNTNO', 'ACCOUNTLEVEL', 'INITDEBIT', 'INITCREDIT', 'SUPERCUSTOMER', 'BLACKLIST', 'PRIVATEACCOUNT', 'NOTES']));
  const partyDetails = rows('ACCOUNTDETAILS').map((d) => pick(d, ['ACCOUNTORDERS', 'CARDNO', 'MOBILE', 'PHONE1']));
  return {
    party_accounts: partyAccounts, party_details: partyDetails,
    items, barcodes, lots, documents, balances,
    summary: {
      supplier_balances: balances.suppliers.length, supplier_balances_fils: balances.suppliers_total_fils,
      customer_balances: balances.customers.length, customer_balances_fils: balances.customers_total_fils,
      items: items.length, active_items: items.filter((i) => i.is_active).length, barcodes: barcodes.length,
      scientific_names: new Set(items.map((i) => i.scientific).filter(Boolean)).size,
      items_with_scientific: items.filter((i) => i.scientific).length,
      retail_items: items.filter((i) => i.per_box > 1).length,
      suppliers: new Set([...items.map((i) => i.supplier), ...documents.map((d) => d.supplier)].filter(Boolean)).size,
      stock_items: items.filter((i) => i.qty_base > 0).length, lots: lots.length,
      items_with_exact_lots: exactLots, items_with_single_lot: fallbackLots,
      stock_value_fils: Math.round(items.reduce((s, i) => s + (i.avg_cost_fils * i.qty_base) / i.per_box, 0)),
      documents: Object.fromEntries(DOCS.map(([type]) => [type, { count: count(type), total_fils: sumOf(type) }])),
      lines: documents.reduce((s, d) => s + d.lines.length, 0),
    },
  };
}

// ينفّذ الاستيراد في قاعدة فارغة داخل معاملة واحدة.
export function applySmartDump(db, prepared, { user = 'استيراد' } = {}) {
  if (db.prepare('SELECT COUNT(*) AS n FROM items').get().n || db.prepare('SELECT COUNT(*) AS n FROM documents').get().n) {
    throw new Error('قاعدة البيانات تحتوي مواداً أو مستندات. الاستيراد من النسخة الاحتياطية يعمل على قاعدة فارغة فقط.');
  }
  const cache = new Map();
  const lookup = (table, name) => {
    if (!name) return null;
    const key = `${table}:${name.toLowerCase()}`;
    if (!cache.has(key)) {
      const row = db.prepare(`SELECT id FROM ${table} WHERE name = ? COLLATE NOCASE`).get(name);
      cache.set(key, row ? row.id : Number(db.prepare(`INSERT INTO ${table} (name) VALUES (?)`).run(name).lastInsertRowid));
    }
    return cache.get(key);
  };
  const taxId = (pct) => {
    const key = `tax:${pct}`;
    if (!cache.has(key)) {
      const row = db.prepare('SELECT id FROM tax_rates WHERE rate_pct = ?').get(pct);
      cache.set(key, row ? row.id : Number(db.prepare("INSERT INTO tax_rates (name, rate_pct, margin_pct, price_method) VALUES (?, ?, 0, 'none')").run(`ضريبة ${pct}%`, pct).lastInsertRowid));
    }
    return cache.get(key);
  };

  tx(db, () => {
    const insertItem = db.prepare(`INSERT INTO items
      (code, name, scientific_id, shelf_id, supplier_id, tax_id, cost_fils, sale_fils, strips_per_box, pills_per_strip, pill_fils,
       reorder_level, has_expiry, is_discountable, is_active, is_service, commission_pct, offer_fils, offer_from, offer_to, notes, retail_unit_unknown)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`);
    for (const i of prepared.items) {
      i.id = Number(insertItem.run(
        i.code, i.name, lookup('scientific_names', i.scientific), lookup('shelves', i.shelf), lookup('suppliers', i.supplier), taxId(i.tax_pct),
        i.cost_fils, i.sale_fils, i.per_box, i.unit_fils, i.reorder_level, i.has_expiry, i.is_discountable, i.is_active, i.is_service,
        i.commission_pct, i.offer?.fils ?? null, i.offer?.from ?? null, i.offer?.to ?? null, i.notes, i.per_box > 1 ? 1 : 0
      ).lastInsertRowid);
    }
    const insertBarcode = db.prepare('INSERT INTO item_barcodes (item_id, barcode) VALUES (?, ?)');
    for (const b of prepared.barcodes) insertBarcode.run(b.item.id, b.code);

    const insertLot = db.prepare("INSERT INTO lots (item_id, expiry, cost_fils, sale_fils, qty_base, source_type) VALUES (?, ?, ?, ?, ?, 'opening')");
    for (const l of prepared.lots) insertLot.run(l.item.id, l.expiry, l.item.avg_cost_fils, l.sale_fils, l.qty_base);

    // الأرشيف: لا يغيّر الرصيد، والترقيم يكمل من حيث توقف البرنامج القديم.
    const insertDoc = db.prepare(`INSERT INTO documents
      (type, number, seq, doc_date, doc_time, supplier_id, party_name, ref_no, pay_mode, gross_fils, invoice_discount_fils, net_fils, tax_fils,
       total_fils, cost_fils, notes, user_name, legacy, legacy_ref)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?)`);
    const insertLine = db.prepare(`INSERT INTO document_lines
      (document_id, line_no, item_id, expiry, qty_base, bonus_base, qty_text, price_fils, unit_price_fils, sale_fils, discount_pct,
       gross_fils, net_fils, tax_pct, tax_fils, total_fils, cost_fils)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`);
    const insertPayment = db.prepare('INSERT INTO document_payments (document_id, method, amount_fils) VALUES (?, ?, ?)');
    const markSent = db.prepare("UPDATE documents SET einv_status = 'SUBMITTED', einv_qr = ? WHERE id = ?");
    const usedNumbers = new Set();
    const maxSeq = {};
    for (const d of prepared.documents) {
      // مستند بلا تسلسل في القديم يأخذ رقماً مميزاً ولا يؤثر على تسلسل النظام الجديد.
      let number = d.seq ? `${PREFIX[d.type]}-${String(d.seq).padStart(6, '0')}` : `${PREFIX[d.type]}-OLD${d.old_no}`;
      if (usedNumbers.has(number)) number = `${number}-${d.old_no}`; // رقم مكرر في القديم
      while (usedNumbers.has(number)) number += 'x';
      usedNumbers.add(number);
      maxSeq[d.type] = Math.max(maxSeq[d.type] || 0, d.seq);
      const id = Number(insertDoc.run(
        d.type, number, d.seq, d.doc_date, d.doc_time, lookup('suppliers', d.supplier), d.party_name, d.ref_no, d.pay_mode,
        d.gross_fils, d.invoice_discount_fils, d.net_fils, d.tax_fils, d.total_fils, d.cost_fils, d.notes, d.user_name, d.legacy_ref
      ).lastInsertRowid);
      if (d.einv) markSent.run(d.einv.qr, id);
      d.lines.forEach((l, i) => insertLine.run(
        id, i + 1, l.item.id, l.expiry, l.qty_base, l.bonus_base, stockText(l.qty_base, l.item.per_box), l.price_fils, l.unit_price_fils,
        l.sale_fils, l.discount_pct, l.total_fils, l.total_fils, l.tax_pct, l.tax_fils, l.total_fils, l.cost_fils
      ));
      if (d.type === 'sale' || d.type === 'sale_return') insertPayment.run(id, d.pay_mode, d.total_fils);
    }
    for (const [type, seq] of Object.entries(maxSeq)) setSetting(db, `seq_${type}`, seq);
    // أرصدة الموردين والعملاء لحظة النسخة تصبح أرصدة افتتاحية.
    if (prepared.balances) applySmartBalances(db, prepared.balances);
    audit(db, { user, entity: 'import', action: 'smart-dump', after: prepared.summary });
  });
  return prepared.summary;
}
