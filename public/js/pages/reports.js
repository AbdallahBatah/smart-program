// التقارير: قائمة التقارير على الجانب، وفلاتر وجدول ومجاميع، مع طباعة A4 وتصدير CSV.
import { api, lookups } from '../api.js';
import { h, money, formatDate, setChildren, toast } from '../ui.js';

const DOC_TYPES = [['', 'كل الأنواع'], ['sale', 'مبيعات'], ['purchase', 'مشتريات'], ['stock_in', 'سند إدخال'], ['sale_return', 'مرتجع بيع'], ['purchase_return', 'مرتجع شراء'], ['stock_out', 'سند إخراج'], ['dispose', 'إتلاف']];
const qty = (v) => (v == null ? '' : (Math.round(Number(v) * 1000) / 1000).toLocaleString('en'));
const cell = (c, v) => (c.type === 'money' ? money(v || 0) : c.type === 'num' ? qty(v) : c.type === 'date' ? formatDate(v) : v ?? '');
const cls = (c) => (c.type === 'money' || c.type === 'num' || c.type === 'date' ? 'num' : c.type === 'ltr' ? 'ltr' : '');

export async function reportsPage(view) {
  const list = await api.get('/api/reports');
  const today = new Date().toISOString().slice(0, 10);
  const state = { key: list[0].key, from: `${today.slice(0, 7)}-01`, to: today, days: 90, supplier: 0, doctype: '' };
  let last = null;
  const menu = h('div', { class: 'rep-menu' });
  const filters = h('div', { class: 'rep-filters' });
  const out = h('div', {});
  view.append(h('div', { class: 'page-head' }, h('h1', {}, 'التقارير')), h('div', { class: 'rep' }, menu, h('div', { class: 'rep-main' }, filters, out)));

  const field = (label, input) => h('label', { class: 'rep-field' }, h('span', {}, label), input);
  function drawMenu() {
    const groups = [...new Set(list.map((r) => r.group))];
    setChildren(menu, ...groups.flatMap((g) => [h('div', { class: 'rep-group' }, g),
      ...list.filter((r) => r.group === g).map((r) => h('button', { type: 'button', class: `rep-item ${r.key === state.key ? 'active' : ''}`, onclick: () => { state.key = r.key; drawMenu(); drawFilters(); run(); } }, r.title))]));
  }
  function drawFilters() {
    const def = list.find((r) => r.key === state.key);
    const has = (f) => def.filters.includes(f);
    const input = (key, type) => h('input', { type, value: state[key], onchange: (e) => { state[key] = e.target.value; } });
    setChildren(filters,
      has('from') ? field('من تاريخ', input('from', 'date')) : null,
      has('to') ? field('إلى تاريخ', input('to', 'date')) : null,
      has('days') ? field('خلال (يوم)', h('input', { type: 'number', min: 1, class: 'num', style: 'width:90px', value: state.days, onchange: (e) => { state.days = e.target.value; } })) : null,
      has('supplier') ? field('المورد', h('select', { onchange: (e) => { state.supplier = e.target.value; } }, h('option', { value: 0 }, 'كل الموردين'),
        ...lookups.suppliers.map((s) => h('option', { value: s.id, selected: Number(state.supplier) === s.id }, s.name)))) : null,
      has('doctype') ? field('نوع المستند', h('select', { onchange: (e) => { state.doctype = e.target.value; } }, ...DOC_TYPES.map(([v, t]) => h('option', { value: v, selected: state.doctype === v }, t)))) : null,
      h('button', { class: 'btn primary', type: 'button', onclick: run }, 'عرض التقرير'),
      h('button', { class: 'btn', type: 'button', onclick: print }, 'طباعة'),
      h('button', { class: 'btn', type: 'button', onclick: exportCsv }, 'تصدير Excel'));
  }

  function table(r, limit = 500) {
    const rows = r.rows.slice(0, limit);
    return h('table', { class: 'grid rep-table' },
      h('thead', {}, h('tr', {}, ...r.columns.map((c) => h('th', { class: cls(c) }, c.label)))),
      h('tbody', {}, ...rows.map((row) => h('tr', {}, ...r.columns.map((c) => h('td', { class: cls(c) }, cell(c, row[c.key])))))),
      Object.keys(r.totals).length ? h('tfoot', {}, h('tr', {}, ...r.columns.map((c, i) => h('td', { class: cls(c) }, c.total ? cell(c, r.totals[c.key]) : i === 0 ? 'المجموع' : '')))) : null);
  }
  async function run() {
    setChildren(out, h('p', { class: 'muted' }, 'جارٍ تجهيز التقرير…'));
    try {
      const q = new URLSearchParams({ from: state.from, to: state.to, days: state.days, supplier: state.supplier, doctype: state.doctype });
      last = await api.get(`/api/reports/${state.key}?${q}`);
      setChildren(out,
        h('p', { class: 'muted' }, last.hint, ' ', h('b', { class: 'num' }, `${last.rows.length.toLocaleString('en')} سطر`), last.rows.length > 500 ? ' (يُعرض أول 500، والطباعة والتصدير يشملان الكل)' : ''),
        last.rows.length ? h('div', { class: 'table-wrap' }, table(last)) : h('div', { class: 'card' }, 'لا بيانات لهذا التقرير بهذه الفلاتر.'));
    } catch (err) {
      setChildren(out, h('p', { class: 'ai-error' }, err.message));
    }
  }
  function print() {
    if (!last) return;
    if (window.__DEMO__) return toast('الطباعة تعمل في البرنامج الفعلي.', 'info');
    const s = lookups.settings;
    const root = document.getElementById('print-root');
    root.replaceChildren(h('div', { class: 'paper a4 rep-paper' },
      h('div', { class: 'p-head' }, s.pharmacy_logo ? h('img', { class: 'p-logo', src: s.pharmacy_logo, alt: '' }) : null,
        h('div', { class: 'p-name' }, s.pharmacy_name || 'الصيدلية'), h('div', {}, last.title),
        h('div', { class: 'num' }, `${formatDate(last.params.from)} - ${formatDate(last.params.to)}`)),
      table(last, Infinity)));
    document.body.dataset.print = 'a4';
    window.print();
  }
  // CSV مع BOM ليفتحه Excel بالعربية مباشرة. المبالغ بالدينار.
  function exportCsv() {
    if (!last) return;
    if (window.__DEMO__) return toast('التصدير يعمل في البرنامج الفعلي.', 'info');
    const esc = (v) => `"${String(v ?? '').replace(/"/g, '""')}"`;
    const val = (c, v) => (c.type === 'money' ? ((v || 0) / 1000).toFixed(3) : c.type === 'num' ? (v == null ? '' : Math.round(v * 1000) / 1000) : v ?? '');
    const lines = [last.columns.map((c) => esc(c.label)).join(','), ...last.rows.map((row) => last.columns.map((c) => esc(val(c, row[c.key]))).join(','))];
    const a = h('a', { href: URL.createObjectURL(new Blob(['﻿', lines.join('\r\n')], { type: 'text/csv;charset=utf-8' })), download: `${last.title} ${last.params.to}.csv` });
    document.body.append(a);
    a.click();
    a.remove();
    toast(`صُدّر التقرير «${last.title}».`);
  }
  drawMenu();
  drawFilters();
  run();
}
