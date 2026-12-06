// العمولات: نسبة من قيمة سطر البيع تُحسب للمستخدم الذي باع.
// ثلاثة مصادر: مادة قريبة الانتهاء (خلال عدد أيام من تاريخ البيع)، مادة عليها عمولة في بطاقتها، وحساب (مورد المادة أو حساب الزبون).
// إن انطبق أكثر من مصدر على السطر تُحسب النسبة الأعلى مرة واحدة. القواعد تُحفظ في الإعدادات وتسري من تاريخ بدئها.
import { getSetting, setSetting, audit } from '../db.js';
import { bad, readJson, HttpError, intParam, notFound } from '../http.js';
import { currentUser, currentUserName } from '../context.js';
import { businessDay } from '../shift.js';

const isDay = (v) => /^\d{4}-\d{2}-\d{2}$/.test(v || '');
const dayDiff = (a, b) => Math.round((Date.parse(`${a}T00:00:00Z`) - Date.parse(`${b}T00:00:00Z`)) / 86400000);
const KINDS = ['near', 'supplier', 'account'];
export const KIND_LABEL = { near: 'قريب الانتهاء', item: 'عمولة المادة', supplier: 'مورد', account: 'حساب' };

export function commissionRules(db) {
  let rules;
  try { rules = JSON.parse(getSetting(db, 'commission_rules', 'null')); } catch { rules = null; }
  // القاعدة الأساسية موجودة دائماً: قريب الانتهاء خلال 90 يوماً، ونسبتها يحددها المدير (صفر = متوقفة).
  if (!Array.isArray(rules)) rules = [];
  if (!rules.some((r) => r.kind === 'near')) rules.unshift({ id: 1, kind: 'near', days: 90, pct: 0, from: '2000-01-01', active: true });
  return rules;
}

// عمولة سطور البيع ضمن شرط على المستندات. تعيد سطراً لكل سطر بيع له عمولة.
export function commissionLines(db, where, args) {
  const rules = commissionRules(db).filter((r) => r.active && r.pct > 0);
  const near = rules.filter((r) => r.kind === 'near');
  const bySupplier = rules.filter((r) => r.kind === 'supplier');
  const byAccount = rules.filter((r) => r.kind === 'account');
  const out = [];
  const rows = db.prepare(`SELECT d.id AS document_id, d.number, d.doc_date, d.user_name, d.party_name, l.item_id, i.name AS item_name, i.supplier_id, i.commission_pct,
      l.expiry, l.qty_text, l.total_fils
    FROM document_lines l JOIN documents d ON d.id = l.document_id JOIN items i ON i.id = l.item_id
    WHERE d.type = 'sale' AND d.status = 'posted' AND l.total_fils > 0 AND ${where} ORDER BY d.id, l.line_no`).all(args);
  for (const r of rows) {
    let best = null;
    const offer = (kind, pct, note) => { if (pct > 0 && (!best || pct > best.pct)) best = { kind, pct, note }; };
    if (r.commission_pct > 0) offer('item', r.commission_pct, '');
    if (r.expiry) {
      const left = dayDiff(r.expiry, r.doc_date);
      for (const n of near) if (r.doc_date >= n.from && left >= 0 && left <= n.days) offer('near', n.pct, `ينتهي بعد ${left} يوماً`);
    }
    for (const s of bySupplier) if (r.doc_date >= s.from && r.supplier_id === s.supplier_id) offer('supplier', s.pct, s.name || '');
    const party = (r.party_name || '').toLowerCase();
    for (const a of byAccount) if (r.doc_date >= a.from && party && party === String(a.name || '').toLowerCase()) offer('account', a.pct, a.name);
    if (best) out.push({ ...r, kind: best.kind, pct: best.pct, note: best.note, commission_fils: Math.round((r.total_fils * best.pct) / 100) });
  }
  return out;
}

// عمولة يوم العمل الحالي: لمستخدم واحد أو للجميع.
export function commissionToday(db, userName = null) {
  const day = businessDay(db);
  const rows = commissionLines(db, `d.legacy = 0 AND d.created_at >= :a AND d.created_at < :b${userName !== null ? ' AND d.user_name = :me' : ''}`,
    { a: day.from, b: day.to, ...(userName !== null ? { me: userName } : {}) });
  const by = {};
  for (const r of rows) by[r.user_name || ''] = (by[r.user_name || ''] || 0) + r.commission_fils;
  return { total_fils: rows.reduce((n, r) => n + r.commission_fils, 0), by_user: by };
}

export function registerCommission(router, db) {
  const adminOnly = () => { const me = currentUser(); if (me && me.role !== 'admin') throw new HttpError(403, 'إعداد العمولات وتقريرها للمدير فقط.'); };
  const today = () => businessDay(db).date;

  router.get('/api/commission/rules', () => {
    adminOnly();
    return {
      rules: commissionRules(db).filter((r) => r.active),
      items: db.prepare('SELECT id, code, name, commission_pct FROM items WHERE commission_pct > 0 ORDER BY name LIMIT 2000').all(),
      suppliers: db.prepare('SELECT id, name FROM suppliers ORDER BY name').all(),
    };
  });

  // حفظ القواعد النشطة. قاعدة تغيّرت نسبتها أو أيامها تبدأ من اليوم، والمحذوفة تتوقف.
  router.put('/api/commission/rules', async ({ req }) => {
    adminOnly();
    const b = await readJson(req);
    if (!Array.isArray(b.rules)) throw bad('القواعد غير صحيحة');
    const old = commissionRules(db);
    let nextId = old.reduce((n, r) => Math.max(n, r.id), 0) + 1;
    const wanted = b.rules.map((r, i) => {
      if (!KINDS.includes(r.kind)) throw bad(`القاعدة ${i + 1}: نوعها غير معروف`);
      const pct = Number(r.pct);
      if (!Number.isFinite(pct) || pct < 0 || pct > 100) throw bad(`القاعدة ${i + 1}: النسبة بين 0 و100`);
      const rule = { kind: r.kind, pct };
      if (r.kind === 'near') {
        rule.days = Math.round(Number(r.days));
        if (!(rule.days >= 1 && rule.days <= 730)) throw bad('أيام قرب الانتهاء بين 1 و730');
      } else if (r.kind === 'supplier') {
        const s = db.prepare('SELECT id, name FROM suppliers WHERE id = ?').get(Number(r.supplier_id));
        if (!s) throw bad(`القاعدة ${i + 1}: المورد غير موجود`);
        rule.supplier_id = s.id; rule.name = s.name;
      } else {
        rule.name = String(r.name ?? '').trim();
        if (!rule.name) throw bad(`القاعدة ${i + 1}: اكتب اسم الحساب`);
      }
      return rule;
    });
    if (wanted.filter((r) => r.kind === 'near').length !== 1) throw bad('قاعدة قرب الانتهاء واحدة');
    const same = (a, r) => a.kind === r.kind && a.pct === r.pct && (a.days || 0) === (r.days || 0) && (a.supplier_id || 0) === (r.supplier_id || 0) && String(a.name || '').toLowerCase() === String(r.name || '').toLowerCase();
    const active = old.filter((r) => r.active);
    const kept = [];
    const next = old.filter((r) => !r.active);
    for (const w of wanted) {
      const match = active.find((a) => same(a, w) && !kept.includes(a));
      if (match) kept.push(match); else next.push({ id: nextId++, ...w, from: today(), active: true });
    }
    for (const a of active) next.push(kept.includes(a) ? a : { ...a, active: false, until: today() });
    setSetting(db, 'commission_rules', JSON.stringify(next.slice(-400)));
    audit(db, { user: currentUserName(), entity: 'settings', entityId: 0, action: 'commission_rules', before: { rules: active.length }, after: { rules: wanted } });
    return { rules: commissionRules(db).filter((r) => r.active) };
  });

  // عمولة مادة بعينها: تُحفظ في بطاقة المادة (صفر = إلغاء).
  router.put('/api/commission/items/:id', async ({ req, params }) => {
    adminOnly();
    const id = intParam(params.id);
    const pct = Number((await readJson(req)).pct);
    if (!Number.isFinite(pct) || pct < 0 || pct > 100) throw bad('النسبة بين 0 و100');
    const item = db.prepare('SELECT id, name, commission_pct FROM items WHERE id = ?').get(id);
    if (!item) throw notFound('المادة غير موجودة');
    db.prepare("UPDATE items SET commission_pct = ?, updated_at = datetime('now') WHERE id = ?").run(pct, id);
    audit(db, { user: currentUserName(), entity: 'items', entityId: id, action: 'commission', before: { commission_pct: item.commission_pct }, after: { commission_pct: pct } });
    return { id, name: item.name, commission_pct: pct };
  });

  // تقرير العمولات لكل مستخدم في فترة (للمدير).
  router.get('/api/commission/report', ({ query }) => {
    adminOnly();
    const to = isDay(query.get('to')) ? query.get('to') : today();
    const from = isDay(query.get('from')) ? query.get('from') : `${to.slice(0, 7)}-01`;
    const rows = commissionLines(db, 'd.doc_date BETWEEN :a AND :b', { a: from, b: to });
    const users = new Map();
    for (const r of rows) {
      const name = r.user_name || 'بلا مستخدم';
      if (!users.has(name)) users.set(name, { user_name: name, lines: 0, base_fils: 0, commission_fils: 0, near_fils: 0, item_fils: 0, supplier_fils: 0, account_fils: 0 });
      const u = users.get(name);
      u.lines += 1; u.base_fils += r.total_fils; u.commission_fils += r.commission_fils; u[`${r.kind}_fils`] += r.commission_fils;
    }
    const list = [...users.values()].sort((a, b) => b.commission_fils - a.commission_fils);
    return {
      from, to, users: list, total_fils: list.reduce((n, u) => n + u.commission_fils, 0),
      rows: rows.slice(-300).reverse().map((r) => ({ document_id: r.document_id, number: r.number, doc_date: r.doc_date, user_name: r.user_name, item_name: r.item_name, qty_text: r.qty_text, total_fils: r.total_fils, kind: r.kind, pct: r.pct, note: r.note, commission_fils: r.commission_fils })),
    };
  });
}
