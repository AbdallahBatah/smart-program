// المحاسبة: ميزان المراجعة، دفتر الأستاذ، القوائم المالية، شجرة الحسابات، والقيود اليدوية.
// القيود الآلية مشتقة من المستندات (عرض gl). يُضاف إليها قيدان افتتاحيان محسوبان: المخزون الافتتاحي ورصيد الصندوق الافتتاحي.
import { audit, tx, getSetting, setSetting } from '../db.js';
import { bad, notFound, intParam, readJson } from '../http.js';
import { currentUserName } from '../context.js';
import { readFileSync } from 'node:fs';

// Keep the ledger definition in one source. PostgreSQL uses a read-only CTE,
// not a custom database view that could be omitted by Publish's schema diff.
const LEDGER_SQL = readFileSync(new URL('../migrations/010-accounting.sql', import.meta.url), 'utf8')
  .split('CREATE VIEW gl AS')[1].trim().replace(/;\s*$/, '');

const OPENING_DATE = '2000-01-01';
const TYPE = { 1: 'الأصول', 2: 'الخصوم', 3: 'حقوق الملكية', 4: 'الإيرادات', 5: 'التكاليف والمصاريف' };
const isDate = (v) => /^\d{4}-\d{2}-\d{2}$/.test(v || '');

export function registerAccounting(router, db) {
  const ledgerQuery = (sql) => db.dialect === 'postgres' && /\bFROM gl\b/i.test(sql) ? `WITH gl AS (${LEDGER_SQL}) ${sql}` : sql;
  const all = (sql, ...a) => db.prepare(ledgerQuery(sql)).all(...a);
  const one = (sql, ...a) => db.prepare(ledgerQuery(sql)).get(...a);

  // أسماء الحسابات: الثابتة والمضافة، وحساب لكل تصنيف مصروف (52xx).
  function accountNames() {
    const names = new Map(all('SELECT code, name FROM accounts').map((a) => [a.code, a.name]));
    for (const c of all('SELECT id, name FROM expense_categories')) names.set(`52${String(c.id).padStart(2, '0')}`, `مصروف: ${c.name}`);
    return names;
  }

  // القيدان الافتتاحيان المحسوبان.
  function openingLines() {
    const stock = one(`SELECT COALESCE(SUM(CAST(ROUND(l.qty_base * 1.0 / (MAX(1, i.strips_per_box) * MAX(1, i.pills_per_strip)) * l.cost_fils) AS INTEGER)), 0) AS v FROM lots l JOIN items i ON i.id = l.item_id WHERE l.qty_base > 0`).v;
    const moved = one("SELECT COALESCE(SUM(debit - credit), 0) AS v FROM gl WHERE account = '1301'").v;
    const inv = stock - moved; // ما كان في المخزون قبل أي حركة مسجلة في البرنامج
    const float = Number(getSetting(db, 'cash_float_fils', '200000'));
    const lines = [];
    const add = (account, amount, memo) => { if (amount) lines.push({ date: OPENING_DATE, ref: 'افتتاحي', memo, account, debit: Math.max(amount, 0), credit: Math.max(-amount, 0) }); };
    add('1301', inv, 'مخزون افتتاحي'); add('3101', -inv, 'مخزون افتتاحي');
    add('1101', float, 'رصيد الصندوق الافتتاحي'); add('3101', -float, 'رصيد الصندوق الافتتاحي');
    return lines;
  }

  // أرصدة الحسابات: الافتتاحي قبل from، وحركة الفترة، والختامي.
  function balances(from, to) {
    const map = new Map();
    const slot = (code) => map.get(code) || map.set(code, { open: 0, debit: 0, credit: 0 }).get(code);
    for (const r of all('SELECT account, SUM(debit) AS d, SUM(credit) AS c FROM gl WHERE date < ? GROUP BY account', from)) slot(r.account).open += r.d - r.c;
    for (const r of all('SELECT account, SUM(debit) AS d, SUM(credit) AS c FROM gl WHERE date BETWEEN ? AND ? GROUP BY account', from, to)) { slot(r.account).debit += r.d; slot(r.account).credit += r.c; }
    for (const l of openingLines()) {
      if (l.date < from) slot(l.account).open += l.debit - l.credit;
      else if (l.date <= to) { slot(l.account).debit += l.debit; slot(l.account).credit += l.credit; }
    }
    const names = accountNames();
    return [...map.entries()].map(([code, v]) => ({ code, name: names.get(code) || code, group: TYPE[code[0]] || 'أخرى', open_fils: v.open, debit_fils: v.debit, credit_fils: v.credit, balance_fils: v.open + v.debit - v.credit }))
      .sort((a, b) => a.code.localeCompare(b.code));
  }
  const period = (query) => {
    const today = new Date().toISOString().slice(0, 10);
    return { from: isDate(query.get('from')) ? query.get('from') : `${today.slice(0, 4)}-01-01`, to: isDate(query.get('to')) ? query.get('to') : today };
  };

  router.get('/api/accounting/accounts', () => [...accountNames().entries()].map(([code, name]) => ({ code, name, group: TYPE[code[0]] || 'أخرى' })).sort((a, b) => a.code.localeCompare(b.code)));

  router.post('/api/accounting/accounts', async ({ req }) => {
    const b = await readJson(req);
    const code = String(b.code ?? '').trim();
    const name = String(b.name ?? '').trim();
    if (!/^[1-5]\d{3}$/.test(code)) throw bad('رقم الحساب 4 أرقام يبدأ بـ 1 (أصول) إلى 5 (مصاريف)', 'code');
    if (code.startsWith('52')) throw bad('أرقام 52xx محجوزة لتصنيفات المصاريف. أضف تصنيفاً من الصندوق.', 'code');
    if (!name) throw bad('اكتب اسم الحساب', 'name');
    if (one('SELECT 1 FROM accounts WHERE code = ?', code)) throw bad('رقم الحساب مستخدم', 'code');
    db.prepare('INSERT INTO accounts (code, name) VALUES (?, ?)').run(code, name);
    return { code, name };
  });

  // ميزان المراجعة.
  router.get('/api/accounting/trial', ({ query }) => {
    const { from, to } = period(query);
    const rows = balances(from, to).filter((r) => r.open_fils || r.debit_fils || r.credit_fils);
    const t = (k) => rows.reduce((s, r) => s + r[k], 0);
    return { from, to, rows, totals: { open_fils: t('open_fils'), debit_fils: t('debit_fils'), credit_fils: t('credit_fils'), balance_fils: t('balance_fils') } };
  });

  // دفتر الأستاذ لحساب.
  router.get('/api/accounting/ledger', ({ query }) => {
    const { from, to } = period(query);
    const account = String(query.get('account') || '');
    const name = accountNames().get(account);
    if (!name) throw notFound('الحساب غير موجود');
    const extra = openingLines().filter((l) => l.account === account);
    const before = one('SELECT COALESCE(SUM(debit - credit), 0) AS v FROM gl WHERE account = ? AND date < ?', account, from).v + extra.filter((l) => l.date < from).reduce((s, l) => s + l.debit - l.credit, 0);
    let balance = before;
    const rows = [...extra.filter((l) => l.date >= from && l.date <= to), ...all('SELECT date, ref, memo, debit, credit FROM gl WHERE account = ? AND date BETWEEN ? AND ? ORDER BY date, ref LIMIT 5000', account, from, to)]
      .map((r) => ({ date: r.date, ref: r.ref, memo: r.memo, debit_fils: r.debit, credit_fils: r.credit, balance_fils: (balance += r.debit - r.credit) }));
    return { account, name, from, to, open_fils: before, rows, balance_fils: balance };
  });

  // القوائم المالية: المتاجرة، الأرباح والخسائر، والميزانية.
  router.get('/api/accounting/statements', ({ query }) => {
    const { from, to } = period(query);
    const rows = balances(from, to);
    const move = (code) => { const r = rows.find((x) => x.code === code); return r ? r.debit_fils - r.credit_fils : 0; };
    const sales = -move('4101');
    const returns = move('4102');
    const cogs = move('5101');
    const gross = sales - returns - cogs;
    // ضريبة المبيعات المحصَّلة في الفترة (بعد ضريبة المرتجعات): لعرض الربح مع الضريبة وبدونها.
    const salesTax = -move('2102');
    const otherIncome = rows.filter((r) => r.code[0] === '4' && !['4101', '4102'].includes(r.code)).map((r) => ({ name: r.name, amount_fils: -(r.debit_fils - r.credit_fils) })).filter((r) => r.amount_fils);
    const expenses = rows.filter((r) => r.code[0] === '5' && r.code !== '5101').map((r) => ({ name: r.name, amount_fils: r.debit_fils - r.credit_fils })).filter((r) => r.amount_fils);
    const net = gross + otherIncome.reduce((s, r) => s + r.amount_fils, 0) - expenses.reduce((s, r) => s + r.amount_fils, 0);
    // الميزانية حتى تاريخ to: أرصدة ختامية. الأرباح المتراكمة = إيرادات − مصاريف منذ البداية.
    const side = (digit, sign) => rows.filter((r) => r.code[0] === digit).map((r) => ({ code: r.code, name: r.name, amount_fils: sign * r.balance_fils })).filter((r) => r.amount_fils);
    const retained = -rows.filter((r) => r.code[0] === '4' || r.code[0] === '5').reduce((s, r) => s + r.balance_fils, 0);
    const assets = side('1', 1);
    const liabilities = side('2', -1);
    const equity = [...side('3', -1), { code: '', name: 'الأرباح المتراكمة', amount_fils: retained }];
    const sum = (list) => list.reduce((s, r) => s + r.amount_fils, 0);
    return {
      from, to,
      trading: { sales_fils: sales, returns_fils: returns, net_sales_fils: sales - returns, cogs_fils: cogs, gross_fils: gross, sales_tax_fils: salesTax, gross_with_tax_fils: gross + salesTax },
      income: { gross_fils: gross, other_income: otherIncome, expenses, net_fils: net, sales_tax_fils: salesTax, net_with_tax_fils: net + salesTax },
      balance: { assets, liabilities, equity, assets_fils: sum(assets), liabilities_fils: sum(liabilities), equity_fils: sum(equity) },
    };
  });

  // ---------- القيود اليدوية ----------
  router.get('/api/accounting/journal', () => {
    const names = accountNames();
    return all('SELECT * FROM journal_entries ORDER BY id DESC LIMIT 200').map((e) => ({
      ...e, lines: all('SELECT account, debit_fils, credit_fils FROM journal_lines WHERE entry_id = ? ORDER BY id', e.id).map((l) => ({ ...l, name: names.get(l.account) || l.account })),
    }));
  });

  router.post('/api/accounting/journal', async ({ req }) => {
    const b = await readJson(req);
    const names = accountNames();
    const lines = (Array.isArray(b.lines) ? b.lines : []).map((l) => ({ account: String(l.account || ''), debit: Math.round(Number(l.debit_fils) || 0), credit: Math.round(Number(l.credit_fils) || 0) })).filter((l) => l.debit || l.credit);
    if (lines.length < 2) throw bad('القيد يحتاج سطرين على الأقل');
    for (const l of lines) {
      if (!names.has(l.account)) throw bad('اختر حساباً لكل سطر');
      if (l.debit < 0 || l.credit < 0 || (l.debit && l.credit)) throw bad('كل سطر إما مدين أو دائن، وبمبلغ موجب');
    }
    const debit = lines.reduce((s, l) => s + l.debit, 0);
    const credit = lines.reduce((s, l) => s + l.credit, 0);
    if (debit !== credit) throw bad(`القيد غير متوازن: المدين ${(debit / 1000).toFixed(3)} والدائن ${(credit / 1000).toFixed(3)}`);
    const date = isDate(b.doc_date) ? b.doc_date : new Date().toISOString().slice(0, 10);
    const id = tx(db, () => {
      const seq = Number(getSetting(db, 'seq_journal', '0')) + 1;
      setSetting(db, 'seq_journal', seq);
      const entryId = Number(db.prepare('INSERT INTO journal_entries (number, doc_date, memo, user_name) VALUES (?, ?, ?, ?)').run(`JV-${String(seq).padStart(6, '0')}`, date, String(b.memo ?? '').trim() || null, currentUserName()).lastInsertRowid);
      const ins = db.prepare('INSERT INTO journal_lines (entry_id, account, debit_fils, credit_fils) VALUES (?, ?, ?, ?)');
      for (const l of lines) ins.run(entryId, l.account, l.debit, l.credit);
      audit(db, { entity: 'journal_entries', entityId: entryId, action: 'create', after: { debit_fils: debit } });
      return entryId;
    });
    return one('SELECT * FROM journal_entries WHERE id = ?', id);
  });

  router.delete('/api/accounting/journal/:id', ({ params }) => {
    const id = intParam(params.id);
    const e = one('SELECT * FROM journal_entries WHERE id = ?', id);
    if (!e) throw notFound('القيد غير موجود');
    db.prepare('DELETE FROM journal_entries WHERE id = ?').run(id);
    audit(db, { entity: 'journal_entries', entityId: id, action: 'delete', before: { number: e.number } });
    return { ok: true };
  });
}
