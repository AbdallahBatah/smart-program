// العمل بلا اتصال: البيع يستمر من نسخة محلية للمواد ذات الرصيد، وتُحفظ الفواتير في قائمة انتظار تُرحَّل عند عودة الاتصال.
// بقية الشاشات تحتاج اتصالاً. لا يستورد هذا الملف api.js (حتى لا تتكون حلقة)، فيستعمل fetch مباشرة.
import { parseGs1, looseCodes } from './gs1.js';
import { calcSale, parseSaleQty, formatSaleQty } from './docs-calc.js';

const DB_NAME = 'pharmacy-offline';
const enabled = () => !window.__DEMO__ && 'indexedDB' in window;
export const offlineState = { online: true, pending: 0, failed: 0, catalogAt: null, items: 0 };

// ---------- تخزين مفتاح/قيمة في IndexedDB ----------
let dbPromise = null;
function store() {
  dbPromise ||= new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, 1);
    req.onupgradeneeded = () => req.result.createObjectStore('kv');
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
  return dbPromise;
}
async function kvGet(key) {
  const db = await store();
  return new Promise((resolve, reject) => {
    const r = db.transaction('kv').objectStore('kv').get(key);
    r.onsuccess = () => resolve(r.result ?? null);
    r.onerror = () => reject(r.error);
  });
}
async function kvSet(key, value) {
  const db = await store();
  return new Promise((resolve, reject) => {
    const tx = db.transaction('kv', 'readwrite');
    tx.objectStore('kv').put(value, key);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

let catalogTimer = null;
let catalogRequest = null;
const changed = () => window.dispatchEvent(new CustomEvent('offline-change'));
const stockText = (qtyBase, perBox) => { const b = Math.floor(qtyBase / perBox); const u = qtyBase % perBox; return u ? (b + u / 1000).toFixed(3) : String(b); };
const perBoxOf = (item) => Math.max(1, item.strips_per_box) * Math.max(1, item.pills_per_strip);
function refreshTexts(item) {
  const perBox = perBoxOf(item);
  item.lots = item.lots.filter((l) => l.qty_base > 0);
  for (const l of item.lots) { l.qty_boxes = l.qty_base / perBox; l.qty_text = stockText(l.qty_base, perBox); }
  item.qty_base = item.lots.reduce((s, l) => s + l.qty_base, 0);
  item.stock_boxes = item.qty_base / perBox;
  item.stock_text = stockText(item.qty_base, perBox);
  return item;
}

async function recount() {
  const queue = (await kvGet('queue')) || [];
  offlineState.pending = queue.filter((q) => q.status === 'pending').length;
  offlineState.failed = queue.filter((q) => q.status === 'failed').length;
  changed();
}

// ---------- عند الاتصال: حفظ ما يلزم للعمل بلا اتصال ----------
// يُستدعى من api.js بعد كل طلب ناجح.
export function noteOnline(method, path, data) {
  if (!enabled()) return;
  const was = offlineState.online;
  offlineState.online = true;
  if (method === 'GET' && ['/api/me', '/api/lookups', '/api/sales/today'].includes(path)) kvSet(`get:${path}`, data).catch(() => {});
  if (!was) { changed(); syncNow(); }
  // بعد بيع أو حركة مخزون وأنت متصل تُحدَّث النسخة المحلية بعد قليل لتبقى أرصدتها قريبة من الفعلية.
  if (method !== 'GET' && /^\/api\/(sales|purchases|stock-vouchers|sale-returns|stocktake|documents)/.test(path)) {
    clearTimeout(catalogTimer);
    catalogTimer = setTimeout(refreshCatalog, 20_000);
  }
}

// يحدّث النسخة المحلية للمواد ذات الرصيد.
export async function refreshCatalog() {
  if (!enabled()) return;
  if (catalogRequest) return catalogRequest;
  catalogRequest = (async () => {
    try {
      const res = await fetch('/api/offline/catalog');
      if (!res.ok) return;
      const data = await res.json();
      await kvSet('catalog', data);
      offlineState.catalogAt = data.at;
      offlineState.items = data.items.length;
      changed();
    } catch { /* بلا اتصال: تبقى النسخة السابقة */ }
  })();
  try { return await catalogRequest; } finally { catalogRequest = null; }
}

// ---------- بلا اتصال: الرد من النسخة المحلية ----------
const fail = (message, field) => { const e = new Error(message); e.field = field; e.offline = true; throw e; };

async function saleOffline(body) {
  const catalog = (await kvGet('catalog')) || fail('لا نسخة محلية من المواد بعد. افتح البرنامج مرة وأنت متصل ليتمكن من البيع بلا اتصال.');
  if (!body.lines?.length) fail('الفاتورة فارغة. أضف مادة أولاً.');
  if (body.replace_id) fail('تعديل فاتورة محفوظة يحتاج اتصالاً.');
  if (body.payments?.some((p) => p.method === 'insurance') || body.redeem_points) fail('البيع على التأمين واستبدال النقاط يحتاجان اتصالاً.');
  const now = new Date();
  const today = now.toISOString().slice(0, 10);
  const lines = body.lines.map((raw, i) => {
    const n = i + 1;
    const item = catalog.items.find((x) => x.id === Number(raw.item_id)) || fail(`السطر ${n}: المادة غير موجودة في النسخة المحلية`);
    const lot = item.lots.find((x) => x.id === Number(raw.lot_id)) || fail(`السطر ${n}: اختر تشغيلة «${item.name}»`);
    if (lot.expiry && lot.expiry < today) fail(`«${item.name}» منتهية الصلاحية (${lot.expiry}) ولا تُباع`);
    const q = parseSaleQty(raw.qty) || fail(`السطر ${n}: الكمية غير صحيحة`);
    const strips = Math.max(1, item.strips_per_box);
    const pills = Math.max(1, item.pills_per_strip);
    let unit = null;
    let unitPrice = null;
    let unitBase = 0;
    if (q.units > 0) {
      if (strips > 1 && pills > 1) unit = raw.unit === 'strip' ? 'strip' : 'pill';
      else if (pills > 1) unit = 'pill';
      else if (strips > 1) unit = 'strip';
      else fail(`«${item.name}» لا تُباع بالتجزئة.`);
      unitPrice = unit === 'strip' ? item.strip_fils : item.pill_fils;
      unitBase = unit === 'strip' ? pills : 1;
      if (q.units >= (unit === 'strip' ? strips : strips * pills)) fail(`السطر ${n}: الوحدات تساوي علبة أو أكثر. اكتبها علباً.`);
      if (!unitPrice) fail(`«${item.name}» بلا سعر ${unit === 'strip' ? 'شريط' : 'حبة'}.`);
    }
    const offer = item.offer_fils && item.offer_from <= today && item.offer_to >= today ? item.offer_fils : null;
    const list = offer ?? lot.sale_fils;
    const custom = Number.isInteger(Number(raw.price_fils)) && Number(raw.price_fils) > 0 ? Number(raw.price_fils) : null;
    return { item, lot, q, unit, qtyBase: q.boxes * strips * pills + q.units * unitBase, box_fils: custom ?? list, unit_fils: custom && unitPrice && list > 0 ? Math.round((unitPrice * custom) / list) : unitPrice, discount_pct: Number(raw.discount_pct) || 0, tax_pct: item.tax_pct || 0 };
  });
  const calc = calcSale({
    lines: lines.map((l) => ({ boxes: l.q.boxes, units: l.q.units, box_fils: l.box_fils, unit_fils: l.unit_fils, discount_pct: l.discount_pct, tax_pct: l.tax_pct })),
    discount: body.discount,
  });
  const partyName = String(body.party_name ?? '').trim() || null;
  const payments = body.payments?.length ? body.payments : [{ method: 'cash', amount_fils: calc.total_fils }];
  if (payments.reduce((s, p) => s + p.amount_fils, 0) !== calc.total_fils) fail('مجموع الدفعات لا يساوي قيمة الفاتورة', 'payments');
  if (payments.some((p) => p.method === 'credit') && !partyName) fail('البيع بالذمم يحتاج اسم الحساب', 'party_name');
  const wanted = new Map();
  for (const l of lines) wanted.set(l.lot, (wanted.get(l.lot) || 0) + l.qtyBase);
  for (const [lot, qty] of wanted) if (lot.qty_base < qty) fail('الرصيد في النسخة المحلية لا يكفي لإحدى المواد');
  for (const l of lines) l.lot.qty_base -= l.qtyBase;
  for (const l of lines) refreshTexts(l.item);

  const queue = (await kvGet('queue')) || [];
  const seq = ((await kvGet('seq')) || 0) + 1;
  const offlineId = (crypto.randomUUID ? crypto.randomUUID() : `${Date.now()}-${Math.random().toString(16).slice(2)}`).replace(/[^A-Za-z0-9-]/g, '');
  const doc = {
    id: -seq, offline: true, type: 'sale', type_label: 'فاتورة مبيعات', number: `OFF-${String(seq).padStart(4, '0')}`, doc_date: today, party_name: partyName,
    pay_mode: payments.length > 1 ? 'split' : payments[0].method, gross_fils: calc.gross_fils, line_discount_fils: calc.line_discount_fils, invoice_discount_fils: calc.invoice_discount_fils,
    tax_fils: calc.tax_fils, total_fils: calc.total_fils, payments, notes: null, legacy: 0,
    lines: lines.map((l, i) => ({
      line_no: i + 1, item_id: l.item.id, lot_id: l.lot.id, item_name: l.item.name, expiry: l.lot.expiry, qty_base: l.qtyBase, bonus_base: 0, qty_text: formatSaleQty(l.q), unit: l.unit,
      price_fils: l.box_fils, unit_price_fils: l.unit_fils, discount_pct: l.discount_pct, gross_fils: calc.lines[i].gross_fils, net_fils: calc.lines[i].net_fils, tax_fils: calc.lines[i].tax_fils, total_fils: calc.lines[i].total_fils,
    })),
    controlled_items: lines.filter((l) => l.item.is_controlled).map((l) => l.item.name),
  };
  queue.push({ offline_id: offlineId, at: now.toISOString(), status: 'pending', error: null, doc, body: { ...body, payments, offline_id: offlineId, offline_at: now.toISOString() } });
  await kvSet('queue', queue);
  await kvSet('seq', seq);
  await kvSet('catalog', catalog);
  await recount();
  return doc;
}

// يُستدعى من api.js حين يتعذر الوصول إلى الخادم. يعيد { data } أو يرمي خطأً برسالة واضحة.
export async function offlineHandle(method, path, body) {
  if (!enabled()) return null;
  if (offlineState.online) { offlineState.online = false; changed(); }
  const url = new URL(path, location.origin);
  const p = url.pathname;
  if (method === 'GET') {
    if (['/api/me', '/api/lookups', '/api/sales/today'].includes(p)) {
      const cached = await kvGet(`get:${p}`);
      if (cached) return { data: cached };
      if (p === '/api/lookups') { const c = await kvGet('catalog'); if (c) return { data: c.lookups }; }
      return null;
    }
    if (p === '/api/alerts') return { data: { alerts: [] } };
    const catalog = await kvGet('catalog');
    if (p === '/api/items' && catalog) {
      const q = (url.searchParams.get('q') || '').trim().toLowerCase();
      const limit = Number(url.searchParams.get('limit')) || 50;
      const rows = catalog.items.filter((i) => i.qty_base > 0 && (!q || i.name.toLowerCase().includes(q) || String(i.code).startsWith(q) || i.barcodes.some((b) => b.startsWith(q)) || (i.scientific_name || '').toLowerCase().includes(q)));
      return { data: { rows: rows.slice(0, limit).map((i) => ({ ...i, barcode: i.barcodes[0] || null })), total: rows.length, offset: 0, limit } };
    }
    const byCode = p.match(/^\/api\/items\/by-code\/(.+)$/);
    if (byCode && catalog) {
      const code = decodeURIComponent(byCode[1]);
      const find = (c) => catalog.items.find((i) => i.barcodes.includes(c) || String(i.code) === c);
      let item = find(code);
      // رمز GS1 على العبوة يعمل بلا اتصال أيضاً.
      const scan = item ? null : parseGs1(code);
      if (!item) for (const c of scan ? scan.codes : looseCodes(code)) { item = find(c); if (item) break; }
      if (item && scan) item = { ...item, scan: { expiry: scan.expiry || null, batch: scan.batch || null, serial: scan.serial || null, produced: scan.produced || null, gtin: scan.gtin } };
      return item ? { data: item } : fail('لا مادة بهذا الباركود في النسخة المحلية (المواد ذات الرصيد فقط).');
    }
    const byId = p.match(/^\/api\/items\/(\d+)$/);
    if (byId && catalog) {
      const item = catalog.items.find((i) => i.id === Number(byId[1]));
      return item ? { data: item } : fail('المادة غير موجودة في النسخة المحلية.');
    }
  }
  if (method === 'POST' && p === '/api/sales') return { data: await saleOffline(body) };
  return fail('أنت بلا اتصال، وهذه العملية تحتاج الإنترنت. البيع يعمل، وتُرحَّل فواتيره تلقائياً عند عودة الاتصال.');
}

// ---------- الترحيل ----------
let syncing = false;
export async function syncNow() {
  if (!enabled() || syncing) return { sent: 0 };
  syncing = true;
  let sent = 0;
  try {
    let queue = (await kvGet('queue')) || [];
    for (const entry of queue.filter((q) => q.status === 'pending')) {
      let res;
      try {
        res = await fetch('/api/sales', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(entry.body) });
      } catch {
        break; // ما زال بلا اتصال
      }
      if ([502, 503, 504].includes(res.status)) break;
      const data = await res.json().catch(() => ({}));
      queue = (await kvGet('queue')) || [];
      const at = queue.findIndex((q) => q.offline_id === entry.offline_id);
      if (at < 0) continue;
      if (res.ok) { queue.splice(at, 1); sent++; } else if (res.status === 401) { await kvSet('queue', queue); break; } else { queue[at].status = 'failed'; queue[at].error = data.error || `خطأ ${res.status}`; }
      await kvSet('queue', queue);
    }
    if (sent) { offlineState.online = true; await refreshCatalog(); window.dispatchEvent(new CustomEvent('offline-synced', { detail: { sent } })); }
  } finally {
    syncing = false;
    await recount();
  }
  return { sent };
}

export const queueList = async () => (await kvGet('queue')) || [];

// ---------- نسخة محلية على هذا الجهاز ----------
// كل فاتورة بيع تُحفظ من هذا الجهاز (متصلاً أو لا) تُسجَّل في متصفحه أيضاً، ويمكن تنزيل السجل ملفاً.
const JOURNAL_MAX = 5000;
export async function recordLocalSale(doc) {
  if (!enabled() || !doc) return;
  try {
    const journal = (await kvGet('journal')) || [];
    journal.push({ at: new Date().toISOString(), synced: !doc.offline, number: doc.number, doc_date: doc.doc_date, total_fils: doc.total_fils, pay_mode: doc.pay_mode,
      party_name: doc.party_name || null, user_name: doc.user_name || null,
      lines: (doc.lines || []).map((l) => ({ item: l.item_name || l.name, qty: l.qty_text, total_fils: l.total_fils })) });
    await kvSet('journal', journal.slice(-JOURNAL_MAX));
  } catch { /* النسخة المحلية إضافية ولا توقف البيع */ }
}
export async function localCopy() {
  const [journal, queue, catalog] = await Promise.all([kvGet('journal'), kvGet('queue'), kvGet('catalog')]);
  return { exported_at: new Date().toISOString(), note: 'نسخة محلية من هذا الجهاز: سجل فواتير البيع المحفوظة منه، والفواتير المنتظرة، ونسخة المواد. ليست نسخة احتياطية كاملة لقاعدة البيانات.',
    sales_journal: journal || [], pending_queue: queue || [], catalog: catalog || null };
}
export async function retryEntry(offlineId) {
  const queue = (await kvGet('queue')) || [];
  const e = queue.find((q) => q.offline_id === offlineId);
  if (e) { e.status = 'pending'; e.error = null; await kvSet('queue', queue); }
  return syncNow();
}
export async function discardEntry(offlineId) {
  await kvSet('queue', ((await kvGet('queue')) || []).filter((q) => q.offline_id !== offlineId));
  await recount();
}

export async function initOffline() {
  if (!enabled()) return;
  try {
    const c = await kvGet('catalog');
    if (c) { offlineState.catalogAt = c.at; offlineState.items = c.items.length; }
    await recount();
  } catch { /* متصفح بلا تخزين: يعمل البرنامج متصلاً فقط */ }
  window.addEventListener('online', () => { syncNow(); refreshCatalog(); });
  window.addEventListener('offline', () => { offlineState.online = false; changed(); });
  setInterval(() => { if (offlineState.pending) syncNow(); }, 60_000);
  setInterval(refreshCatalog, 10 * 60_000);
  if ('serviceWorker' in navigator) navigator.serviceWorker.register('/sw.js').catch(() => {});
  refreshCatalog();
  syncNow();
}
