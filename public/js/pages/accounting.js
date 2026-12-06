// المحاسبة: ميزان المراجعة، دفتر الأستاذ، القوائم المالية، القيود اليدوية، وشجرة الحسابات.
import { api, lookups } from '../api.js';
import { h, money, formatDate, toast, setChildren, confirmDialog } from '../ui.js';

const toFils = (text) => Math.round(Number(String(text).replace(',', '.')) * 1000) || 0;

export async function accountingPage(view) {
  if (window.__DEMO__) {
    view.append(h('div', { class: 'page-head' }, h('h1', {}, 'المحاسبة')),
      h('div', { class: 'card' }, h('h3', {}, 'هذه الشاشة في البرنامج الفعلي'), h('p', {}, 'ميزان المراجعة ودفتر الأستاذ والقوائم المالية والقيود تعمل في البرنامج الفعلي على Replit.')));
    return;
  }
  const today = new Date().toISOString().slice(0, 10);
  const state = { tab: 'trial', from: `${today.slice(0, 4)}-01-01`, to: today, account: '1101' };
  let accounts = [];
  const tabs = h('div', { class: 'seg' });
  const bar = h('div', { class: 'rep-filters' });
  const body = h('div', {});
  view.append(h('div', { class: 'page-head' }, h('h1', {}, 'المحاسبة'), h('div', { class: 'spacer' }), tabs), bar, body);
  const TABS = [['trial', 'ميزان المراجعة'], ['ledger', 'دفتر الأستاذ'], ['statements', 'القوائم المالية'], ['journal', 'القيود اليدوية'], ['chart', 'شجرة الحسابات']];
  const drawTabs = () => setChildren(tabs, ...TABS.map(([v, t]) => h('button', { type: 'button', class: v === state.tab ? 'active' : '', 'aria-pressed': v === state.tab, onclick: () => { state.tab = v; drawTabs(); draw(); } }, t)));
  const q = () => `from=${state.from}&to=${state.to}`;
  const accountSelect = (value, onchange) => h('select', { onchange }, ...accounts.map((a) => h('option', { value: a.code, selected: a.code === value }, `${a.code} · ${a.name}`)));
  const print = () => {
    if (!body.firstChild) return;
    const s = lookups.settings;
    document.getElementById('print-root').replaceChildren(h('div', { class: 'paper a4 rep-paper' },
      h('div', { class: 'p-head' }, s.pharmacy_logo ? h('img', { class: 'p-logo', src: s.pharmacy_logo, alt: '' }) : null, h('div', { class: 'p-name' }, s.pharmacy_name || 'الصيدلية'),
        h('div', {}, TABS.find(([v]) => v === state.tab)[1]), h('div', { class: 'num' }, `${formatDate(state.from)} - ${formatDate(state.to)}`)), body.cloneNode(true)));
    document.body.dataset.print = 'a4';
    window.print();
  };
  function drawBar() {
    const dated = ['trial', 'ledger', 'statements'].includes(state.tab);
    setChildren(bar,
      dated ? h('label', { class: 'rep-field' }, h('span', {}, 'من تاريخ'), h('input', { type: 'date', value: state.from, onchange: (e) => { state.from = e.target.value; } })) : null,
      dated ? h('label', { class: 'rep-field' }, h('span', {}, 'إلى تاريخ'), h('input', { type: 'date', value: state.to, onchange: (e) => { state.to = e.target.value; } })) : null,
      state.tab === 'ledger' ? h('label', { class: 'rep-field' }, h('span', {}, 'الحساب'), accountSelect(state.account, (e) => { state.account = e.target.value; draw(); })) : null,
      dated ? h('button', { class: 'btn primary', type: 'button', onclick: draw }, 'عرض') : null,
      dated ? h('button', { class: 'btn', type: 'button', onclick: print }, 'طباعة') : null);
  }
  const sideName = (v) => (v >= 0 ? `${money(v)} مدين` : `${money(-v)} دائن`);

  async function trial() {
    const t = await api.get(`/api/accounting/trial?${q()}`);
    const ok = t.totals.debit_fils === t.totals.credit_fils;
    setChildren(body,
      h('p', { class: ok ? 'ai-summary ok' : 'ai-summary warn' }, ok ? 'الميزان متوازن: مجموع المدين يساوي مجموع الدائن.' : 'الميزان غير متوازن. أخبر الدعم.'),
      h('div', { class: 'table-wrap' }, h('table', { class: 'grid rep-table' },
        h('thead', {}, h('tr', {}, h('th', {}, 'الحساب'), h('th', {}, 'الاسم'), h('th', { class: 'num' }, 'رصيد أول المدة'), h('th', { class: 'num' }, 'مدين'), h('th', { class: 'num' }, 'دائن'), h('th', { class: 'num' }, 'الرصيد'))),
        h('tbody', {}, ...t.rows.map((r) => h('tr', { style: 'cursor:pointer', title: 'فتح دفتر الأستاذ', onclick: () => { state.account = r.code; state.tab = 'ledger'; drawTabs(); draw(); } },
          h('td', { class: 'num' }, r.code), h('td', {}, r.name), h('td', { class: 'num' }, r.open_fils ? sideName(r.open_fils) : ''), h('td', { class: 'num' }, money(r.debit_fils)), h('td', { class: 'num' }, money(r.credit_fils)), h('td', { class: 'num' }, h('b', {}, sideName(r.balance_fils)))))),
        h('tfoot', {}, h('tr', {}, h('td', {}, 'المجموع'), h('td', {}, ''), h('td', {}, ''), h('td', { class: 'num' }, money(t.totals.debit_fils)), h('td', { class: 'num' }, money(t.totals.credit_fils)), h('td', {}, ''))))));
  }
  async function ledger() {
    const l = await api.get(`/api/accounting/ledger?account=${state.account}&${q()}`);
    setChildren(body,
      h('p', {}, h('b', {}, `${l.account} · ${l.name}`), ' — رصيد أول المدة: ', h('span', { class: 'num' }, sideName(l.open_fils)), ' · الرصيد: ', h('b', { class: 'num' }, sideName(l.balance_fils))),
      l.rows.length ? h('div', { class: 'table-wrap' }, h('table', { class: 'grid rep-table' },
        h('thead', {}, h('tr', {}, h('th', {}, 'التاريخ'), h('th', {}, 'المستند'), h('th', {}, 'البيان'), h('th', { class: 'num' }, 'مدين'), h('th', { class: 'num' }, 'دائن'), h('th', { class: 'num' }, 'الرصيد'))),
        h('tbody', {}, ...l.rows.slice(0, 1000).map((r) => h('tr', {}, h('td', { class: 'num' }, r.date === '2000-01-01' ? 'افتتاحي' : formatDate(r.date)), h('td', { class: 'num' }, r.ref), h('td', {}, r.memo),
          h('td', { class: 'num' }, r.debit_fils ? money(r.debit_fils) : ''), h('td', { class: 'num' }, r.credit_fils ? money(r.credit_fils) : ''), h('td', { class: 'num' }, sideName(r.balance_fils))))))) : h('div', { class: 'card' }, 'لا حركات على هذا الحساب في الفترة.'));
  }
  async function statements() {
    const s = await api.get(`/api/accounting/statements?${q()}`);
    const row = (label, v, strong = false) => h('div', { class: `p-row ${strong ? 'strong' : ''}` }, h('span', {}, label), h('span', { class: 'num' }, money(v)));
    const list = (rows) => rows.map((r) => row(r.name, r.amount_fils));
    setChildren(body, h('div', { class: 'dash-grid' },
      h('section', { class: 'card paper-like' }, h('h3', {}, 'حساب المتاجرة'),
        row('المبيعات', s.trading.sales_fils), row('مرتجعات المبيعات', -s.trading.returns_fils), row('صافي المبيعات', s.trading.net_sales_fils), row('كلفة البضاعة المباعة', -s.trading.cogs_fils), row('مجمل الربح', s.trading.gross_fils, true),
        h('h3', { style: 'margin-top:18px' }, 'الأرباح والخسائر'),
        row('مجمل الربح', s.income.gross_fils), ...list(s.income.other_income), ...s.income.expenses.map((r) => row(r.name, -r.amount_fils)), row('صافي الربح بدون ضريبة', s.income.net_fils, true),
        row('ضريبة المبيعات المحصَّلة (بعد المرتجعات)', s.income.sales_tax_fils), row('صافي الربح مع الضريبة', s.income.net_with_tax_fils, true)),
      h('section', { class: 'card paper-like' }, h('h3', {}, `الميزانية حتى ${formatDate(s.to)}`),
        h('h4', { class: 'bs-head' }, 'الأصول'), ...list(s.balance.assets), row('مجموع الأصول', s.balance.assets_fils, true),
        h('h4', { class: 'bs-head' }, 'الخصوم'), ...list(s.balance.liabilities), row('مجموع الخصوم', s.balance.liabilities_fils, true),
        h('h4', { class: 'bs-head' }, 'حقوق الملكية'), ...list(s.balance.equity), row('مجموع حقوق الملكية', s.balance.equity_fils, true),
        row('الخصوم + حقوق الملكية', s.balance.liabilities_fils + s.balance.equity_fils, true))),
      h('p', { class: 'ai-note' }, 'القيود تُشتق آلياً من فواتير وسندات البرنامج الجديد. أرشيف Smart لا يدخل فيها؛ المخزون ورصيد الصندوق عند البدء يظهران رصيداً افتتاحياً. راجع القوائم مع محاسبك قبل اعتمادها.'));
  }
  async function journal() {
    const entries = await api.get('/api/accounting/journal');
    const date = h('input', { type: 'date', value: today });
    const memo = h('input', { type: 'text', placeholder: 'البيان', style: 'flex:1;min-width:220px' });
    let lines = [{ account: '1102', debit: '', credit: '' }, { account: '3101', debit: '', credit: '' }];
    const box = h('div', {});
    const totals = h('span', { class: 'muted' });
    const drawLines = () => {
      setChildren(box, ...lines.map((l, i) => h('div', { class: 'rep-filters', style: 'margin-bottom:6px' },
        accountSelect(l.account, (e) => { l.account = e.target.value; }),
        h('input', { type: 'text', inputMode: 'decimal', class: 'num ltr', placeholder: 'مدين', value: l.debit, style: 'width:120px', oninput: (e) => { l.debit = e.target.value; sum(); } }),
        h('input', { type: 'text', inputMode: 'decimal', class: 'num ltr', placeholder: 'دائن', value: l.credit, style: 'width:120px', oninput: (e) => { l.credit = e.target.value; sum(); } }),
        lines.length > 2 ? h('button', { class: 'btn small ghost', type: 'button', onclick: () => { lines.splice(i, 1); drawLines(); } }, '×') : null)));
      sum();
    };
    const sum = () => {
      const d = lines.reduce((s, l) => s + toFils(l.debit), 0);
      const c = lines.reduce((s, l) => s + toFils(l.credit), 0);
      totals.textContent = `المدين ${money(d)} · الدائن ${money(c)}${d === c ? '' : ` · الفرق ${money(Math.abs(d - c))}`}`;
      totals.className = d === c ? 'muted' : 'neg';
    };
    setChildren(body,
      h('section', { class: 'card' }, h('h3', {}, 'قيد يدوي جديد'),
        h('p', { class: 'muted' }, 'للحركات التي لا مستند لها في البرنامج: رأس مال، قرض، تسوية بنكية، إهلاك. الفواتير والسندات تُقيَّد آلياً.'),
        h('div', { class: 'rep-filters', style: 'margin-bottom:8px' }, date, memo), box,
        h('div', { class: 'rep-filters' }, h('button', { class: 'btn small', type: 'button', onclick: () => { lines.push({ account: '1101', debit: '', credit: '' }); drawLines(); } }, 'إضافة سطر'), totals,
          h('button', { class: 'btn primary', type: 'button', onclick: async () => {
            try {
              const e = await api.post('/api/accounting/journal', { doc_date: date.value, memo: memo.value, lines: lines.map((l) => ({ account: l.account, debit_fils: toFils(l.debit), credit_fils: toFils(l.credit) })) });
              toast(`حُفظ القيد ${e.number}`);
              draw();
            } catch (err) {
              toast(err.message, 'error');
            }
          } }, 'حفظ القيد'))),
      entries.length ? h('div', { class: 'table-wrap' }, h('table', { class: 'grid' },
        h('thead', {}, h('tr', {}, h('th', {}, 'القيد'), h('th', {}, 'التاريخ'), h('th', {}, 'البيان'), h('th', {}, 'السطور'), h('th', {}, ''))),
        h('tbody', {}, ...entries.map((e) => h('tr', {}, h('td', { class: 'num' }, e.number), h('td', { class: 'num' }, formatDate(e.doc_date)), h('td', {}, e.memo || ''),
          h('td', {}, ...e.lines.map((l) => h('div', {}, `${l.name}: `, h('span', { class: 'num' }, l.debit_fils ? `${money(l.debit_fils)} مدين` : `${money(l.credit_fils)} دائن`)))),
          h('td', {}, h('button', { class: 'btn small', type: 'button', onclick: async () => {
            if (!(await confirmDialog({ title: `حذف القيد ${e.number}`, message: 'يُحذف القيد من الدفاتر.', confirmLabel: 'حذف القيد', danger: true }))) return;
            try { await api.del(`/api/accounting/journal/${e.id}`); draw(); } catch (err) { toast(err.message, 'error'); }
          } }, 'حذف'))))))) : null);
    drawLines();
  }
  function chart() {
    const code = h('input', { type: 'text', class: 'num ltr', placeholder: 'رقم الحساب (4 أرقام)', style: 'width:170px' });
    const name = h('input', { type: 'text', placeholder: 'اسم الحساب' });
    const groups = [...new Set(accounts.map((a) => a.group))];
    setChildren(body,
      h('section', { class: 'card' }, h('h3', {}, 'حساب جديد'),
        h('p', { class: 'muted' }, 'الرقم يبدأ بـ 1 للأصول، 2 للخصوم، 3 لحقوق الملكية، 4 للإيرادات، 5 للمصاريف. حسابات المصاريف 52xx تُنشأ من تصنيفات المصاريف في الصندوق.'),
        h('div', { class: 'rep-filters' }, code, name, h('button', { class: 'btn primary', type: 'button', onclick: async () => {
          try { await api.post('/api/accounting/accounts', { code: code.value, name: name.value }); toast('أُضيف الحساب'); draw(); } catch (err) { toast(err.message, 'error'); }
        } }, 'إضافة الحساب'))),
      h('div', { class: 'dash-grid' }, ...groups.map((g) => h('section', { class: 'card' }, h('h3', {}, g),
        h('table', { class: 'mini' }, h('tbody', {}, ...accounts.filter((a) => a.group === g).map((a) => h('tr', { style: 'cursor:pointer', onclick: () => { state.account = a.code; state.tab = 'ledger'; drawTabs(); draw(); } }, h('td', { class: 'num' }, a.code), h('td', {}, a.name)))))))));
  }
  async function draw() {
    drawBar();
    try {
      accounts = await api.get('/api/accounting/accounts');
      drawBar();
      if (state.tab === 'trial') await trial();
      else if (state.tab === 'ledger') await ledger();
      else if (state.tab === 'statements') await statements();
      else if (state.tab === 'journal') await journal();
      else chart();
    } catch (err) {
      setChildren(body, h('p', { class: 'ai-error' }, err.message));
    }
  }
  drawTabs();
  draw();
}
