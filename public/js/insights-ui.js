// شاشات: البحث السريع، ملخص حركات الصندوق، كشف الأرباح والخسائر، الرسوم البيانية، تعريف الحسابات.
import { api } from './api.js';
import { h, money, formatDate, toast, setChildren, confirmDialog } from './ui.js';
import { chart, barList } from './chart.js';
import { can } from './auth-ui.js';
import { PAY_LABEL, openDocument } from './pages/documents.js';
import { openMovements } from './pages/item-tools.js';

const today = () => new Date().toISOString().slice(0, 10);
const monthStart = () => `${today().slice(0, 7)}-01`;
const jod = (fils) => (fils / 1000).toLocaleString('en', { minimumFractionDigits: 3, maximumFractionDigits: 3 });
const field = (label, input) => h('label', { class: 'rep-field' }, h('span', {}, label), input);
const boxes = (n) => (Math.round(n * 100) / 100).toLocaleString('en');
function modal(title, width, ...children) {
  const dialog = h('dialog', { class: 'ask', style: `width:min(${width}px,97vw)` }, h('h3', {}, title), ...children,
    h('div', { class: 'actions' }, h('button', { class: 'btn', type: 'button', onclick: () => dialog.close() }, 'إغلاق')));
  dialog.addEventListener('close', () => dialog.remove());
  document.body.append(dialog);
  dialog.showModal();
  return dialog;
}

// ---------- البحث السريع عن مادة أو فاتورة ----------
const ITEM_FIELDS = [['name', 'اسم المادة'], ['code', 'الرمز أو الباركود'], ['supplier', 'المورد / الوكيل'], ['group', 'المجموعة'], ['scientific', 'الاسم العلمي'], ['location', 'الموقع']];
const DOC_FIELDS = [['number', 'رقم الفاتورة'], ['date', 'تاريخ الفاتورة'], ['ref', 'رقم السند'], ['party', 'اسم العميل'], ['form', 'رقم النموذج'], ['user', 'اسم المستخدم'], ['total', 'المجموع النهائي']];
export function openQuickSearch({ onItem = null, kind: startKind = 'item', title = 'بحث سريع' } = {}) {
  const state = { kind: startKind, field: startKind === 'item' ? 'name' : 'number' };
  const q = h('input', { type: 'search', autocomplete: 'off', placeholder: 'اكتب ثم Enter' });
  const fields = h('div', { class: 'qs-fields' });
  const out = h('div', { style: 'max-height:52vh;overflow:auto;margin-top:10px' });
  const tabs = h('div', { class: 'qs-tabs' });
  const dialog = modal(title, 980, tabs, h('div', { class: 'qs' }, fields, h('div', { class: 'qs-main' }, h('div', { class: 'with-add' }, q, h('button', { class: 'btn primary', type: 'button', onclick: () => run() }, 'بحث')), out)));
  function drawChoices() {
    setChildren(tabs, ...[['item', 'البحث عن مادة'], ['invoice', 'البحث عن فاتورة']].map(([k, label]) =>
      h('button', { type: 'button', class: `btn ${state.kind === k ? 'primary' : ''}`, onclick: () => { state.kind = k; state.field = k === 'item' ? 'name' : 'number'; q.type = 'search'; q.value = ''; drawChoices(); setChildren(out); q.focus(); } }, label)));
    setChildren(fields, ...(state.kind === 'item' ? ITEM_FIELDS : DOC_FIELDS).map(([k, label]) =>
      h('button', { type: 'button', class: `qs-field ${state.field === k ? 'active' : ''}`, onclick: () => { const was = q.type; state.field = k; drawChoices(); q.type = k === 'date' ? 'date' : 'search'; if (was !== q.type || k === 'total') q.value = ''; q.focus(); if (q.value) run(); } }, label)));
  }
  async function run() {
    if (!q.value.trim()) return q.focus();
    setChildren(out, h('p', { class: 'muted' }, 'جارٍ البحث…'));
    try {
      const r = await api.get(`/api/quick-search?${new URLSearchParams({ kind: state.kind, field: state.field, q: q.value.trim() })}`);
      if (!r.rows.length) return setChildren(out, h('p', { class: 'muted' }, r.restricted ? 'لا نتائج في يومك الحالي. فواتير الأيام السابقة يراها المدير.' : 'لا نتائج.'));
      setChildren(out, state.kind === 'item'
        ? h('table', { class: 'mini' },
            h('thead', {}, h('tr', {}, h('th', {}, 'المادة'), h('th', {}, 'الرمز'), h('th', {}, 'الاسم العلمي'), h('th', {}, 'المورد'), h('th', {}, 'المجموعة'), h('th', {}, 'الموقع'), h('th', { class: 'end' }, 'السعر'), h('th', { class: 'end' }, 'الرصيد'), h('th', {}, ''))),
            h('tbody', {}, ...r.rows.map((row) => h('tr', {},
              h('td', { class: 'ltr' }, onItem ? h('button', { class: 'link ltr', type: 'button', title: 'اختيار هذه المادة', onclick: () => { dialog.close(); onItem(row); } }, row.name) : row.name),
              h('td', { class: 'num' }, row.code || ''), h('td', { class: 'ltr' }, row.scientific || ''), h('td', {}, row.supplier || ''), h('td', {}, row.category || ''), h('td', {}, row.shelf || ''),
              h('td', { class: 'end num' }, money(row.sale_fils)), h('td', { class: 'end num' }, boxes(row.boxes)),
              h('td', {}, h('button', { class: 'btn small', type: 'button', onclick: () => openMovements(row) }, 'الحركة'))))))
        : h('table', { class: 'mini' },
            h('thead', {}, h('tr', {}, h('th', {}, 'الرقم'), h('th', {}, 'التاريخ'), h('th', {}, 'النوع'), h('th', {}, 'العميل'), h('th', {}, 'رقم النموذج'), h('th', {}, 'المستخدم'), h('th', {}, 'الدفع'), h('th', { class: 'end' }, 'المجموع'))),
            h('tbody', {}, ...r.rows.map((d) => h('tr', { style: 'cursor:pointer', tabIndex: 0, title: 'فتح الفاتورة', onclick: () => { dialog.close(); openDocument(d.id); } },
              h('td', { class: 'num' }, d.number), h('td', { class: 'num' }, formatDate(d.doc_date)), h('td', {}, d.type === 'sale' ? 'مبيعات' : 'مرتجع'), h('td', {}, d.party_name || ''),
              h('td', { class: 'num' }, d.approval_no || ''), h('td', {}, d.user_name || ''), h('td', {}, PAY_LABEL[d.pay_mode] || d.pay_mode), h('td', { class: 'end num' }, money(d.total_fils)))))));
    } catch (err) {
      setChildren(out, h('p', { class: 'ai-error' }, err.message));
    }
  }
  q.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); run(); } });
  drawChoices();
  q.focus();
}

// ---------- ملخص حركات الصندوق ----------
export function openCashSummary() {
  const state = { shift: true, from: monthStart(), to: today() };
  const out = h('div', {});
  const controls = h('div', { class: 'rep-filters' });
  modal('ملخص حركات الصندوق', 900, controls, out);
  async function load() {
    setChildren(out, h('p', { class: 'muted' }, 'جارٍ الحساب…'));
    try {
      const s = await api.get(state.shift ? '/api/cash-summary?shift=1' : `/api/cash-summary?from=${state.from}&to=${state.to}`);
      const cell = (v, cls = '') => h('td', { class: `end num ${cls}` }, v ? jod(v) : '0.000');
      setChildren(controls,
        h('button', { type: 'button', class: `btn ${s.mode === 'shift' ? 'primary' : ''}`, onclick: () => { state.shift = true; load(); } }, 'اليوم الحالي'),
        s.restricted ? null : field('من تاريخ', h('input', { type: 'date', value: state.from, onchange: (e) => { state.from = e.target.value; } })),
        s.restricted ? null : field('إلى تاريخ', h('input', { type: 'date', value: state.to, onchange: (e) => { state.to = e.target.value; } })),
        s.restricted ? null : h('button', { type: 'button', class: `btn ${s.mode === 'range' ? 'primary' : ''}`, onclick: () => { state.shift = false; load(); } }, 'عرض الفترة'));
      setChildren(out,
        h('p', { class: 'muted' }, s.mode === 'shift' ? `يوم العمل ${s.day ? formatDate(s.day) : ''} من 7 صباحاً، ويُصفَّر في اليوم التالي.` : `من ${formatDate(s.from)} إلى ${formatDate(s.to)}.`,
          s.own ? ` تظهر لك حركتك أنت فقط${s.user_name ? ` (${s.user_name})` : ''}.` : ''),
        h('div', { class: 'table-wrap' }, h('table', { class: 'grid cash-sum', 'data-plain': '' },
          h('thead', {}, h('tr', {}, h('th', {}, 'البند'), ...s.methods.map((m) => h('th', { class: 'end' }, m.label)))),
          h('tbody', {},
            h('tr', {}, h('td', {}, 'رصيد الصندوق الافتتاحي'), ...s.methods.map((m) => cell(m.key === 'cash' ? s.opening_fils : 0, m.key === 'cash' ? 'strong' : 'muted'))),
            ...s.rows.map((r) => h('tr', {}, h('td', {}, r.label), ...s.methods.map((m) => cell(r.values[m.key], r.values[m.key] ? '' : 'muted'))))),
          h('tfoot', {}, h('tr', {}, h('td', {}, 'رصيد الصندوق'), ...s.methods.map((m) => cell(s.balance[m.key], s.balance[m.key] < 0 ? 'neg' : 'strong')))))),
        h('p', { class: 'muted' }, 'الرصيد = الافتتاحي + المبيعات − مردوداتها − المشتريات + مردوداتها + المقبوضات − المدفوعات والسحوبات. سطرا الخصم للعلم ولا يدخلان في الرصيد.'));
    } catch (err) {
      setChildren(out, h('p', { class: 'ai-error' }, err.message));
    }
  }
  load();
}

// ---------- كشف الأرباح والخسائر مع رسومه ----------
export function profitLossView(root) {
  const state = { from: monthStart(), to: today(), user: '', party: '', method: '', group: 'day' };
  const out = h('div', {});
  const input = (key, type = 'text', placeholder = '') => h('input', { type, value: state[key], placeholder, onchange: (e) => { state[key] = e.target.value; } });
  setChildren(root,
    h('div', { class: 'rep-filters' },
      field('من تاريخ', input('from', 'date')), field('إلى تاريخ', input('to', 'date')), field('اسم العميل', input('party')), field('اسم المستخدم', input('user')),
      field('طريقة الدفع', h('select', { onchange: (e) => { state.method = e.target.value; } }, h('option', { value: '' }, 'الكل'),
        ...['cash', 'card', 'cliq', 'wallet', 'credit', 'insurance', 'split'].map((m) => h('option', { value: m }, PAY_LABEL[m])))),
      h('button', { class: 'btn primary', type: 'button', onclick: load }, 'إنعاش')),
    out);
  async function load() {
    setChildren(out, h('p', { class: 'muted' }, 'جارٍ الحساب…'));
    try {
      const q = new URLSearchParams(state);
      const [p, s] = await Promise.all([api.get(`/api/reports-x/profit-loss?${q}`), api.get(`/api/reports-x/series?from=${state.from}&to=${state.to}&group=${state.from.slice(0, 7) === state.to.slice(0, 7) ? 'day' : 'month'}`)]);
      const row = (ar, en, v, cls = '') => h('tr', { class: cls }, h('td', {}, ar), h('td', { class: 'end num' }, jod(v)), h('td', { class: 'ltr muted' }, en));
      const labels = s.points.map((x) => (s.group === 'day' ? x.k.slice(8) : x.k));
      setChildren(out,
        h('div', { class: 'pl' },
          h('table', { class: 'grid pl-table', 'data-plain': '' }, h('tbody', {},
            row('مجموع المبيعات قبل الضريبة', 'Total Sales Without Tax', p.sales_fils), row('تكلفة المبيعات', 'Cost Sale', p.cost_fils),
            row('مجموع مردودات المبيعات', 'Total Return Sale', p.returns_fils), row('تكلفة مردودات المبيعات', 'Cost Return Sale', p.returns_cost_fils),
            row('مجموع الإتلاف', 'Total Dispose', p.dispose_fils), row('مجموع المصاريف', 'Total Expenses', p.expenses_fils)),
            h('tfoot', {},
              h('tr', { class: p.profit_fils < 0 ? 'neg' : '' }, h('td', {}, 'الربح بدون ضريبة'), h('td', { class: 'end num' }, jod(p.profit_fils)), h('td', { class: 'num' }, `${p.profit_pct.toFixed(3)}% من المبيعات قبل الضريبة`)),
              h('tr', {}, h('td', {}, 'ضريبة المبيعات (بعد المردودات)'), h('td', { class: 'end num' }, jod(p.tax_fils)), h('td', { class: 'ltr muted' }, 'Sales Tax')),
              h('tr', { class: p.profit_with_tax_fils < 0 ? 'neg' : '' }, h('td', {}, 'الربح مع الضريبة'), h('td', { class: 'end num' }, jod(p.profit_with_tax_fils)), h('td', { class: 'num' }, `${p.profit_with_tax_pct.toFixed(3)}% من المبيعات شاملة الضريبة`)))),
          h('p', { class: 'muted' }, `${p.invoices.toLocaleString('en')} فاتورة بيع و${p.return_invoices.toLocaleString('en')} مرتجع. المبيعات بعد خصم الفاتورة وقبل الضريبة، والربح = المبيعات − كلفتها − (المردودات − كلفتها) − الإتلاف − المصاريف، والنسبة من المبيعات.`)),
        chart({ title: 'المبيعات والربح', labels, format: jod, series: [
          { name: 'المبيعات قبل الضريبة', type: 'bar', values: s.points.map((x) => x.net_fils / 1000), format: (v) => v.toFixed(3) },
          { name: 'الربح بدون ضريبة', type: 'line', values: s.points.map((x) => (x.gain_fils || 0) / 1000), format: (v) => v.toFixed(3) },
          { name: 'الربح مع الضريبة', type: 'line', values: s.points.map((x) => (x.gain_with_tax_fils || 0) / 1000), format: (v) => v.toFixed(3) }] }));
    } catch (err) {
      setChildren(out, h('p', { class: 'ai-error' }, err.message));
    }
  }
  load();
}

// ---------- لوحة الرسوم: الفواتير والمبيعات والربحية والمشتريات ----------
export function chartsView(root) {
  const state = { from: monthStart(), to: today(), group: 'day' };
  const out = h('div', {});
  setChildren(root,
    h('div', { class: 'rep-filters' },
      field('من تاريخ', h('input', { type: 'date', value: state.from, onchange: (e) => { state.from = e.target.value; } })),
      field('إلى تاريخ', h('input', { type: 'date', value: state.to, onchange: (e) => { state.to = e.target.value; } })),
      field('التجميع', h('select', { onchange: (e) => { state.group = e.target.value; } }, h('option', { value: 'day' }, 'يومي'), h('option', { value: 'month' }, 'شهري'))),
      h('button', { class: 'btn primary', type: 'button', onclick: load }, 'عرض'),
      ...[['هذا الشهر', monthStart(), 'day'], ['آخر 90 يوماً', new Date(Date.now() - 89 * 86400000).toISOString().slice(0, 10), 'day'], ['هذه السنة', `${today().slice(0, 4)}-01-01`, 'month']].map(([label, from, group]) =>
        h('button', { class: 'btn small', type: 'button', onclick: () => { Object.assign(state, { from, to: today(), group }); chartsView(root); } }, label))),
    out);
  root.querySelector('select').value = state.group;
  async function load() {
    setChildren(out, h('p', { class: 'muted' }, 'جارٍ تجهيز الرسوم…'));
    try {
      const s = await api.get(`/api/reports-x/series?${new URLSearchParams(state)}`);
      const labels = s.points.map((x) => (s.group === 'day' ? `${x.k.slice(8)}/${x.k.slice(5, 7)}` : x.k));
      const v = (key) => s.points.map((x) => (x[key] || 0) / 1000);
      const f3 = (n) => n.toLocaleString('en', { minimumFractionDigits: 3, maximumFractionDigits: 3 });
      const hasGain = s.points.some((x) => x.gain_fils !== undefined);
      setChildren(out,
        chart({ title: 'المبيعات وعدد الفواتير', labels, series: [
          { name: 'المبيعات (دينار)', type: 'bar', values: v('sales_fils'), format: f3 },
          { name: 'عدد الفواتير', type: 'line', axis: 'right', values: s.points.map((x) => x.invoices), format: (n) => n.toLocaleString('en') }] }),
        hasGain ? chart({ title: 'الربحية', labels, series: [
          { name: 'الربح بدون ضريبة (دينار)', type: 'bar', values: v('gain_fils'), format: f3 },
          { name: 'الربح مع الضريبة (دينار)', type: 'bar', values: v('gain_with_tax_fils'), format: f3 },
          { name: 'نسبة الربح %', type: 'line', axis: 'right', values: s.points.map((x) => (x.net_fils > 0 ? Math.max(-100, Math.min(100, Math.round((x.gain_fils * 1000) / x.net_fils) / 10)) : 0)), format: (n) => `${n}%` }] }) : null,
        chart({ title: 'المشتريات مقابل المبيعات', labels, series: [
          { name: 'المبيعات', type: 'bar', values: v('sales_fils'), format: f3 }, { name: 'المشتريات', type: 'bar', values: v('purchases_fils'), format: f3 }] }),
        h('div', { class: 'chart' }, h('h4', { class: 'chart-title' }, 'المبيعات حسب طريقة الدفع'),
          barList(s.methods.map((m) => ({ label: m.label, value: m.amount_fils / 1000 })).sort((a, b) => b.value - a.value), { format: f3 })));
    } catch (err) {
      setChildren(out, h('p', { class: 'ai-error' }, err.message));
    }
  }
  load();
}

// ---------- تعريف الحسابات ----------
export function openParties() {
  const state = { q: '', kind: '' };
  const out = h('div', { style: 'max-height:56vh;overflow:auto;margin-top:10px' });
  const kindSel = h('select', { onchange: (e) => { state.kind = e.target.value; load(); } }, h('option', { value: '' }, 'كل الأنواع'));
  const search = h('input', { type: 'search', placeholder: 'بحث بالاسم أو الرمز أو رقم البطاقة أو الهاتف', oninput: (e) => { state.q = e.target.value; clearTimeout(search.t); search.t = setTimeout(load, 250); } });
  let kinds = {};
  modal('تعريف الحسابات', 1040, h('div', { class: 'with-add' }, search, kindSel, can('definitions') ? h('button', { class: 'btn primary', type: 'button', onclick: () => edit(null) }, 'جديد') : null), out);
  async function load() {
    try {
      const r = await api.get(`/api/parties?${new URLSearchParams(state)}`);
      if (!Object.keys(kinds).length) { kinds = r.kinds; kindSel.append(...Object.entries(kinds).map(([k, label]) => h('option', { value: k }, label))); }
      setChildren(out, r.rows.length ? h('table', { class: 'mini' },
        h('thead', {}, h('tr', {}, h('th', {}, 'اسم الحساب'), h('th', {}, 'الاسم الأجنبي'), h('th', {}, 'النوع'), h('th', {}, 'الرمز'), h('th', {}, 'رقم البطاقة'), h('th', { class: 'end' }, 'مدين'), h('th', { class: 'end' }, 'دائن'), h('th', {}, 'خصائص'))),
        h('tbody', {}, ...r.rows.map((p) => h('tr', { style: 'cursor:pointer', tabIndex: 0, onclick: () => edit(p) },
          h('td', {}, p.name), h('td', { class: 'ltr' }, p.name_en || ''), h('td', {}, p.kind_label), h('td', { class: 'num' }, p.code || ''), h('td', { class: 'num' }, p.card_no || ''),
          h('td', { class: 'end num' }, p.opening_debit_fils ? money(p.opening_debit_fils) : ''), h('td', { class: 'end num' }, p.opening_credit_fils ? money(p.opening_credit_fils) : ''),
          h('td', {}, p.is_blacklisted ? h('span', { class: 'tag bad' }, 'قائمة سوداء') : null, p.is_vip ? h('span', { class: 'tag ok' }, 'مميز') : null, p.is_main ? h('span', { class: 'tag info' }, 'رئيسي') : null,
            p.is_private ? h('span', { class: 'tag' }, 'خاص') : null, p.has_password ? h('span', { class: 'tag warn' }, 'بكلمة سر') : null, p.is_active ? null : h('span', { class: 'tag off' }, 'موقوف'))))))
        : h('p', { class: 'muted' }, r.total ? 'لا حسابات بهذا البحث.' : 'لا حسابات معرَّفة بعد. اضغط «جديد»، أو انقل البيانات من Smart Pharmacy لتُنقل حساباته.'));
    } catch (err) {
      setChildren(out, h('p', { class: 'ai-error' }, err.message));
    }
  }
  function edit(p) {
    const v = p || { kind: 'customer', is_active: true };
    const text = (key, attrs = {}) => h('input', { type: 'text', value: v[key] ?? '', ...attrs });
    const amount = (key) => h('input', { type: 'number', step: '0.001', min: 0, class: 'num', value: v[key] ? (v[key] / 1000).toFixed(3) : '' });
    const check = (key) => h('input', { type: 'checkbox', checked: !!v[key] });
    const f = {
      name: text('name'), name_en: text('name_en', { class: 'ltr' }), parent_name: text('parent_name'), opening_debit_fils: amount('opening_debit_fils'), opening_credit_fils: amount('opening_credit_fils'),
      code: text('code', { class: 'ltr' }), account_no: text('account_no', { class: 'ltr' }), card_no: text('card_no', { class: 'ltr' }), phone: text('phone', { class: 'ltr' }),
      notes: h('textarea', { rows: 3 }, v.notes || ''), is_main: check('is_main'), is_vip: check('is_vip'), is_blacklisted: check('is_blacklisted'), is_private: check('is_private'), is_active: check('is_active'),
      password: h('input', { type: 'password', autocomplete: 'new-password', placeholder: p?.has_password ? 'موضوعة. اكتب جديدة لتبديلها' : 'اختياري' }), hakeem_ref: text('hakeem_ref', { class: 'ltr' }),
    };
    const clear = h('input', { type: 'checkbox' });
    let kind = v.kind;
    const kindsRow = h('div', { class: 'radio-row' }, ...Object.entries(kinds).map(([k, label]) => h('label', {}, h('input', { type: 'radio', name: 'party-kind', checked: k === kind, onchange: () => { kind = k; } }), ` ${label}`)));
    const error = h('p', { class: 'ai-error', hidden: true });
    const lab = (label, input) => h('label', { class: 'pf' }, h('span', {}, label), input);
    const dialog = h('dialog', { class: 'ask', style: 'width:min(760px,97vw)' },
      h('h3', {}, p ? `تعديل حساب: ${p.name}` : 'حساب جديد'),
      h('div', { class: 'party-form' },
        lab('اسم الحساب / عربي', f.name), lab('اسم الحساب / أجنبي', f.name_en), lab('الحساب الرئيسي', f.parent_name),
        h('div', { class: 'pf-2' }, lab('رصيد مدين', f.opening_debit_fils), lab('رصيد دائن', f.opening_credit_fils)),
        h('div', { class: 'pf-2' }, lab('الرمز', f.code), lab('رقم الحساب', f.account_no)),
        h('div', { class: 'pf-2' }, lab('رقم البطاقة', f.card_no), lab('الهاتف', f.phone)),
        h('div', { class: 'pf' }, h('span', {}, 'نوع الحساب'), kindsRow),
        lab('ملاحظات', f.notes),
        h('div', { class: 'radio-row' }, h('label', {}, f.is_main, ' حساب رئيسي'), h('label', {}, f.is_vip, ' زبون مميز'), h('label', {}, f.is_blacklisted, ' القائمة السوداء'), h('label', {}, f.is_private, ' حساب خاص'), h('label', {}, f.is_active, ' فعّال')),
        h('div', { class: 'pf-2' }, lab('كلمة السر للحساب', f.password), p?.has_password ? h('label', { class: 'check' }, clear, ' إزالة كلمة السر') : h('span', {})),
        lab('الربط مع نظام حكيم', f.hakeem_ref),
        h('p', { class: 'muted' }, 'القائمة السوداء تمنع البيع بالذمم لهذا الحساب، وكلمة السر تُطلب عند كل بيع بالذمم له. رصيد الزبون المدين يدخل في كشف الذمم. رقم «حكيم» يُحفظ للمرجع فقط ولا يوجد ربط آلي مع النظام.')),
      error,
      h('div', { class: 'actions' },
        p && can('definitions') ? h('button', { class: 'btn danger', type: 'button', onclick: async () => {
          if (!(await confirmDialog({ title: `حذف الحساب ${p.name}`, message: 'يُحذف التعريف فقط. إن كان له مستندات فأوقفه بدل حذفه.', confirmLabel: 'حذف', danger: true }))) return;
          try { await api.del(`/api/parties/${p.id}`); dialog.close(); toast('حُذف الحساب.'); load(); } catch (err) { error.hidden = false; error.textContent = err.message; }
        } }, 'حذف') : null,
        h('div', { class: 'spacer' }),
        h('button', { class: 'btn', type: 'button', onclick: () => dialog.close() }, 'إلغاء'),
        can('definitions') ? h('button', { class: 'btn primary', type: 'button', onclick: async () => {
          const fils = (el) => Math.round(Number(el.value || 0) * 1000);
          const body = { name: f.name.value, name_en: f.name_en.value, parent_name: f.parent_name.value, kind, code: f.code.value, account_no: f.account_no.value, card_no: f.card_no.value, phone: f.phone.value,
            opening_debit_fils: fils(f.opening_debit_fils), opening_credit_fils: fils(f.opening_credit_fils), notes: f.notes.value, hakeem_ref: f.hakeem_ref.value,
            is_main: f.is_main.checked, is_vip: f.is_vip.checked, is_blacklisted: f.is_blacklisted.checked, is_private: f.is_private.checked, is_active: f.is_active.checked,
            password: f.password.value, clear_password: clear.checked };
          try {
            if (p) await api.put(`/api/parties/${p.id}`, body); else await api.post('/api/parties', body);
            dialog.close();
            toast(p ? 'حُفظ تعديل الحساب.' : 'أُضيف الحساب.');
            load();
          } catch (err) { error.hidden = false; error.textContent = err.message; }
        } }, 'تخزين') : null));
    dialog.addEventListener('close', () => dialog.remove());
    document.body.append(dialog);
    dialog.showModal();
    f.name.focus();
  }
  load();
}
