import { api, lookups } from '../api.js';
import { openBulkPrice, openBulkRetail } from '../stock-tools.js';
import { h, money, formatDate, toast, debounce, setChildren, crudToolbar } from '../ui.js';
import { openItemCard, closeItemCard } from './item-card.js';

const PAGE = 50;

export async function itemsPage(view) {
  const state = { q: '', status: 'active', stock: '', category_id: '', supplier_id: '', offset: 0 };

  const search = h('input', { type: 'search', placeholder: 'ابحث بالاسم، الاسم العلمي، الكود أو الباركود', autocomplete: 'off' });
  const category = h('select', { 'aria-label': 'التصنيف' }, h('option', { value: '' }, 'كل التصنيفات'),
    ...lookups.categories.map((c) => h('option', { value: c.id }, c.name)));
  const supplier = h('select', { 'aria-label': 'المورد' }, h('option', { value: '' }, 'كل الموردين'),
    ...lookups.suppliers.map((s) => h('option', { value: s.id }, s.name)));

  const counters = h('div', { class: 'counters' });
  const tbody = h('tbody');
  const tableWrap = h('div', { class: 'table-wrap' });
  const pager = h('div', { class: 'pager' });

  const table = h('table', { class: 'grid' },
    h('thead', {}, h('tr', {},
      h('th', {}, 'المادة'),
      h('th', { class: 'hide-sm' }, 'الباركود'),
      h('th', { class: 'hide-sm' }, 'المورد'),
      h('th', { class: 'end' }, 'الضريبة'),
      h('th', { class: 'end hide-sm cost-col' }, 'التكلفة'),
      h('th', { class: 'end' }, 'سعر البيع'),
      h('th', { class: 'end' }, 'الرصيد'),
      h('th', { class: 'hide-sm' }, 'أقرب انتهاء'),
      h('th', {}, 'الحالة'))),
    tbody);

  const newItem = () => openItemCard(null, { onSaved: reload });

  view.append(
    h('div', { class: 'page-head' },
      h('h1', {}, 'المواد'),
      h('div', { class: 'spacer' }),
      h('button', { class: 'btn primary', onclick: newItem }, 'مادة جديدة', h('kbd', {}, 'F2'))),
    h('div', { class: 'crud-bar' },
      crudToolbar({
        new: { title: 'تعريف مادة جديدة', key: 'F2', run: newItem },
        edit: { disabled: true, title: 'اضغط على مادة لفتح بطاقتها وتعديلها' },
        delete: { disabled: true, title: 'افتح بطاقة المادة ثم اضغط «حذف»' },
      }).el,
      h('span', { class: 'muted' }, 'اضغط على أي مادة لفتح بطاقتها.'),
      h('div', { class: 'spacer', style: 'flex:1' }),
      h('button', { class: 'btn small', type: 'button', title: 'رفع أو خفض أسعار البيع بنسبة لمورد أو تصنيف', onclick: async () => { if (await openBulkPrice()) reload(); } }, 'تعديل الأسعار بالجملة'),
      h('button', { class: 'btn small', type: 'button', title: 'أسعار الشريط والحبة لمواد كثيرة في جدول واحد', onclick: async () => { if (await openBulkRetail()) reload(); } }, 'تعديل التجزئة بالجملة')),
    counters,
    h('div', { class: 'toolbar' },
      h('div', { class: 'search' }, search, h('kbd', {}, '/')),
      category, supplier),
    tableWrap,
    pager);

  function stockTag(row) {
    if (!row.is_active) return h('span', { class: 'tag off' }, 'موقوفة');
    if (row.is_service) return h('span', { class: 'tag info' }, 'خدمة');
    if (row.qty_base <= 0) return h('span', { class: 'tag bad' }, 'بدون رصيد');
    if (row.reorder_level > 0 && row.stock_boxes <= row.reorder_level) return h('span', { class: 'tag warn' }, 'عند حد الطلب');
    return h('span', { class: 'tag ok' }, 'متوفرة');
  }

  function renderRows(rows) {
    setChildren(tbody, ...rows.map((r) => {
      const open = () => openItemCard(r.id, { onSaved: reload });
      return h('tr', {
        class: r.is_active ? '' : 'inactive', tabIndex: 0, onclick: open,
        onkeydown: (e) => { if (e.key === 'Enter') open(); },
      },
        h('td', {},
          h('div', { class: 'item-name ltr' }, r.name, r.is_controlled ? h('span', { class: 'tag warn', style: 'margin-inline-start:6px' }, 'مراقب') : null),
          h('div', { class: 'item-sub ltr' }, [r.scientific_name, r.category_name, r.shelf_name && `رف ${r.shelf_name}`].filter(Boolean).join('  |  '))),
        h('td', { class: 'num hide-sm' }, r.barcode || r.code),
        h('td', { class: 'hide-sm' }, r.supplier_name || h('span', { class: 'muted' }, '—')),
        h('td', { class: 'end num' }, `${r.tax_pct}%`),
        h('td', { class: 'end num hide-sm cost-col' }, money(r.cost_fils || 0)),
        h('td', { class: 'end num' }, h('b', {}, money(r.sale_fils))),
        h('td', { class: 'end num' }, r.stock_text),
        h('td', { class: 'num hide-sm' }, formatDate(r.nearest_expiry)),
        h('td', {}, stockTag(r)));
    }));
  }

  function renderEmpty(hasFilters) {
    setChildren(tableWrap, 
      hasFilters
        ? h('div', { class: 'empty' },
            h('h2', {}, 'لا مواد مطابقة'),
            h('p', {}, 'غيّر نص البحث أو الفلاتر، أو عرّف المادة إن كانت جديدة.'),
            h('button', { class: 'btn', onclick: resetFilters }, 'إلغاء الفلاتر'))
        : h('div', { class: 'empty' },
            h('h2', {}, 'لا مواد معرّفة بعد'),
            h('p', {}, 'ابدأ بتعريف أول مادة. تحتاج مورداً واحداً على الأقل، ويمكن إضافته من بطاقة المادة مباشرة.'),
            h('button', { class: 'btn primary', onclick: newItem }, 'مادة جديدة')));
  }

  function renderCounters(summary) {
    const total = summary.total || 0;
    const active = summary.active || 0;
    const make = (label, value, cls, filter) => {
      const pressed = state.status === filter.status && state.stock === filter.stock;
      return h('button', {
        class: `counter ${cls}`, 'aria-pressed': String(pressed),
        onclick: () => { Object.assign(state, filter, { offset: 0 }); load(); },
      }, h('span', {}, label), h('b', { class: 'num' }, value));
    };
    setChildren(counters, 
      make('المواد الفعّالة', active, '', { status: 'active', stock: '' }),
      make('عند حد الطلب', summary.at_reorder || 0, 'warn', { status: 'active', stock: 'low' }),
      make('بدون رصيد', summary.out_of_stock || 0, 'bad', { status: 'active', stock: 'out' }),
      make('موقوفة', total - active, '', { status: 'inactive', stock: '' }));
  }

  function renderPager(total) {
    const from = total ? state.offset + 1 : 0;
    const to = Math.min(total, state.offset + PAGE);
    setChildren(pager, 
      h('span', {}, total ? h('span', {}, 'عرض ', h('span', { class: 'num' }, `${from}–${to}`), ' من ', h('span', { class: 'num' }, total)) : ''),
      h('div', { class: 'spacer' }),
      h('button', { class: 'btn small', disabled: state.offset === 0, onclick: () => { state.offset = Math.max(0, state.offset - PAGE); load(); } }, 'السابق'),
      h('button', { class: 'btn small', disabled: to >= total, onclick: () => { state.offset += PAGE; load(); } }, 'التالي'));
    pager.hidden = total <= PAGE;
  }

  let requestId = 0;
  async function load() {
    const mine = ++requestId;
    const params = new URLSearchParams({ limit: PAGE, offset: state.offset, status: state.status });
    for (const key of ['q', 'stock', 'category_id', 'supplier_id']) if (state[key]) params.set(key, state[key]);
    try {
      const [list, summary] = await Promise.all([api.get(`/api/items?${params}`), api.get('/api/items/summary')]);
      if (mine !== requestId) return; // وصل رد أقدم بعد رد أحدث
      renderCounters(summary);
      if (!list.rows.length) {
        const hasFilters = !!(state.q || state.stock || state.category_id || state.supplier_id || state.status !== 'active') || summary.total > 0;
        renderEmpty(hasFilters);
      } else {
        renderRows(list.rows);
        setChildren(tableWrap, table);
      }
      renderPager(list.total);
    } catch (err) {
      toast(err.message, 'error');
    }
  }

  const reload = () => load();
  function resetFilters() {
    Object.assign(state, { q: '', status: 'active', stock: '', category_id: '', supplier_id: '', offset: 0 });
    search.value = '';
    category.value = '';
    supplier.value = '';
    load();
  }

  search.addEventListener('input', debounce(() => { state.q = search.value.trim(); state.offset = 0; load(); }));
  category.addEventListener('change', () => { state.category_id = category.value; state.offset = 0; load(); });
  supplier.addEventListener('change', () => { state.supplier_id = supplier.value; state.offset = 0; load(); });

  function onKey(e) {
    if (document.getElementById('drawer-root').childElementCount || document.querySelector('dialog[open]')) return;
    const typing = /^(INPUT|SELECT|TEXTAREA)$/.test(document.activeElement?.tagName);
    if (e.key === 'F2') { e.preventDefault(); newItem(); }
    else if (e.key === '/' && !typing) { e.preventDefault(); search.focus(); }
  }
  document.addEventListener('keydown', onKey);

  await load();
  search.focus();

  return () => {
    document.removeEventListener('keydown', onKey);
    closeItemCard();
  };
}
