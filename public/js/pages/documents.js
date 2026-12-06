import { api } from '../api.js';
import { h, money, formatDate, toast, debounce, setChildren, promptDialog, confirmDialog, crudToolbar } from '../ui.js';
import { requestEdit } from '../edit-bus.js';
import { einvPanel } from '../jofotara-ui.js';
import { printDocument } from '../print.js';

export const PAY_LABEL = { cash: 'نقدي', card: 'بطاقة', cliq: 'CLIQ', wallet: 'محفظة', credit: 'ذمم', insurance: 'تأمين', split: 'مقسّم', loan: 'إعارة', none: '—' };
const REASON_LABEL = {
  owner: 'سحوبات المالك', loan_out: 'إعارة لصيدلية', loan_return: 'رد إعارة', sample: 'عينات وهدايا', correction: 'تصحيح مخزون',
  expired: 'منتهي الصلاحية', damaged: 'تالف أو مكسور', recalled: 'مسحوب من السوق', other: 'سبب آخر',
};
const UNIT_LABEL = { strip: 'شريط', pill: 'حبة' };
const EDITABLE = ['sale', 'purchase', 'stock_in'];
const NEW_ROUTE = { sale: 'sales', purchase: 'purchases', stock_in: 'purchases', sale_return: 'returns', purchase_return: 'returns', stock_out: 'returns', dispose: 'returns', stocktake: 'stocktake' };
const PAGE = 50;

// القائمة الظاهرة حالياً تُعاد تحميلها عند حذف مستند أو تعديله.
let reloadVisibleList = null;
export const documentsChanged = () => reloadVisibleList?.();

// عرض مستند للقراءة في لوحة جانبية، مع التنقل بين مستندات النوع نفسه والطباعة.
// saved: رسالة تأكيد خضراء تظهر أعلى المستند بعد حفظه مباشرة.
// استعلام عن الرصيد المتبقي من مادة الآن، بتشغيلاتها وتواريخ انتهائها.
async function showStock(itemId) {
  let item;
  try { item = await api.get(`/api/items/${itemId}`); } catch (err) { return toast(err.message, 'error'); }
  const perBox = Math.max(1, item.strips_per_box || 1) * Math.max(1, item.pills_per_strip || 1);
  const qty = (base) => { const boxes = Math.floor(base / perBox); const rest = base - boxes * perBox; return rest ? `${boxes} علبة و${rest} وحدة` : `${boxes}`; };
  const soon = (expiry) => expiry && (Date.parse(expiry) - Date.now()) / 86400000 <= 90;
  const dialog = h('dialog', { class: 'dialog', style: 'max-width:520px;width:92vw' });
  dialog.append(
    h('h3', { class: 'ltr' }, item.name),
    h('p', {}, 'الرصيد المتبقي الآن: ', h('b', { class: 'num', style: 'font-size:20px' }, item.stock_text ?? qty(item.qty_base || 0))),
    item.lots?.length
      ? h('table', { class: 'mini' }, h('thead', {}, h('tr', {}, h('th', {}, 'الانتهاء'), h('th', {}, 'الكمية'), h('th', {}, 'سعر البيع'))),
        h('tbody', {}, ...item.lots.map((lot) => h('tr', {},
          h('td', { class: 'num', style: soon(lot.expiry) ? 'color:var(--red);font-weight:600' : '' }, lot.expiry ? formatDate(lot.expiry) : 'بلا تاريخ'),
          h('td', { class: 'num' }, lot.qty_text ?? qty(lot.qty_base)), h('td', { class: 'num' }, money(lot.sale_fils))))))
      : h('p', { class: 'muted' }, 'لا رصيد من هذه المادة الآن.'),
    h('div', { class: 'actions', style: 'margin-top:12px' }, h('button', { class: 'btn', type: 'button', onclick: () => dialog.close() }, 'إغلاق')));
  dialog.addEventListener('close', () => dialog.remove());
  document.body.append(dialog); dialog.showModal();
}

export async function openDocument(id, { saved = null } = {}) {
  let doc;
  try {
    doc = await api.get(`/api/documents/${id}`);
  } catch (err) {
    return toast(err.message, 'error');
  }
  const root = document.getElementById('drawer-root');
  const isSale = doc.type === 'sale' || doc.type === 'sale_return';
  const nav = doc.nav || {};
  const close = () => { document.removeEventListener('keydown', onKey); root.replaceChildren(); };
  const go = (target) => { if (target && target !== doc.id) { document.removeEventListener('keydown', onKey); openDocument(target); } };
  const onKey = (e) => {
    if (document.querySelector('dialog[open]')) return;
    if (e.key === 'Escape') close();
    // الواجهة من اليمين لليسار: السهم الأيمن للسابق والأيسر للتالي.
    else if (e.key === 'ArrowRight') go(nav.prev_id);
    else if (e.key === 'ArrowLeft') go(nav.next_id);
    else if (e.key === 'Home') go(nav.first_id);
    else if (e.key === 'End') go(nav.last_id);
  };
  const kv = (label, value) => h('div', {}, h('small', {}, label), h('span', {}, value || '—'));
  const row = (label, value, cls = '') => h('div', { class: `row ${cls}` }, h('span', {}, label), h('b', { class: 'num' }, value));
  // بحث: يفتح مستنداً من النوع نفسه برقم سنده أو برقم فاتورة المورد.
  async function findByNumber() {
    const found = await promptDialog({
      title: `بحث في ${doc.type_label}`, label: 'رقم السند أو رقم فاتورة المورد', saveLabel: 'فتح',
      save: async (text) => {
        if (!text) throw new Error('اكتب رقماً للبحث');
        const res = await api.get(`/api/documents?type=${doc.type}&limit=1&q=${encodeURIComponent(text)}`);
        if (!res.rows.length) throw new Error(`لا يوجد ${doc.type_label} يطابق «${text}»`);
        return res.rows[0];
      },
    });
    if (found) go(found.id);
  }
  async function remove() {
    const ok = await confirmDialog({
      title: `حذف ${doc.type_label} ${doc.number}`,
      message: 'سيُعكس أثر المستند على المخزون ويُلغى. رقمه لا يُعاد استخدامه، والحذف يُسجَّل في سجل التعديلات.',
      confirmLabel: 'حذف المستند', danger: true,
    });
    if (!ok) return;
    try {
      await api.del(`/api/documents/${doc.id}`);
      documentsChanged();
      const next = nav.prev_id || nav.next_id;
      if (next) go(next);
      else close();
    } catch (err) {
      toast(err.message, 'error');
    }
  }
  const arrow = (label, title, target) => h('button', {
    class: 'btn small', type: 'button', title, 'aria-label': title, disabled: !target || target === doc.id, onclick: () => go(target),
  }, label);

  const drawer = h('div', { class: 'drawer', role: 'dialog', 'aria-modal': 'true', 'aria-label': doc.type_label },
    h('div', { class: 'drawer-head' },
      h('h2', {}, doc.type_label), h('span', { class: 'code num' }, doc.number),
      doc.legacy ? h('span', { class: 'tag info', title: 'مستند منقول من البرنامج القديم للعرض فقط' }, 'أرشيف') : null,
      h('div', { class: 'spacer' }),
      h('button', { class: 'btn ghost', onclick: close }, 'إغلاق', h('kbd', {}, 'Esc'))),
    h('div', { class: 'doc-toolbar' },
      crudToolbar({
        new: { title: 'مستند جديد من هذا النوع', run: () => { close(); location.hash = NEW_ROUTE[doc.type]; } },
        edit: {
          disabled: !!doc.legacy || !EDITABLE.includes(doc.type),
          title: doc.legacy ? 'مستندات الأرشيف للعرض فقط' : EDITABLE.includes(doc.type) ? 'فتح المستند في شاشته للتعديل، ويحتفظ برقمه' : 'هذا النوع لا يُعدَّل: احذفه وأدخله من جديد',
          run: () => { close(); requestEdit(doc); },
        },
        delete: { disabled: !!doc.legacy, title: doc.legacy ? 'مستندات الأرشيف للعرض فقط' : 'حذف المستند وعكس أثره على المخزون', run: remove },
      }).el,
      h('span', { class: 'sep' }),
      h('button', { class: 'btn small', type: 'button', title: 'فتح مستند برقمه', onclick: findByNumber }, 'بحث'),
      h('button', { class: 'btn small', type: 'button', title: 'كشف الفواتير', onclick: () => { close(); location.hash = 'invoices'; } }, 'القائمة'),
      h('span', { class: 'sep' }),
      h('div', { class: 'doc-nav', role: 'group', 'aria-label': 'التنقل بين المستندات' },
        arrow('⏮ الأول', 'أول مستند (Home)', nav.first_id),
        arrow('▶ السابق', 'المستند السابق (السهم الأيمن)', nav.prev_id),
        h('span', { class: 'muted num' }, nav.count ? `${nav.position} / ${nav.count}` : ''),
        arrow('التالي ◀', 'المستند التالي (السهم الأيسر)', nav.next_id),
        arrow('الأخير ⏭', 'آخر مستند (End)', nav.last_id)),
      h('div', { class: 'spacer' }),
      h('button', { class: 'btn small', type: 'button', onclick: () => printDocument(doc, 'thermal') }, 'طباعة إيصال'),
      h('button', { class: 'btn small', type: 'button', onclick: () => printDocument(doc, 'a4') }, 'طباعة A4')),
    h('div', { class: 'drawer-body' },
      saved ? h('div', { class: 'saved-banner', role: 'status' }, h('span', { class: 'tick', 'aria-hidden': 'true' }, '✓'), h('div', {}, h('b', {}, saved.title), h('div', {}, saved.text))) : null,
      einvPanel(doc, () => go(doc.id)),
      h('section', { class: 'card' }, h('div', { class: 'kv' },
        kv('التاريخ', h('span', { class: 'num' }, formatDate(doc.doc_date), doc.doc_time ? ` ${doc.doc_time}` : '')),
        doc.user_name ? kv('المستخدم', doc.user_name) : null,
        kv(isSale ? 'الحساب' : 'المورد', isSale ? doc.party_name : doc.supplier_name),
        !isSale && doc.ref_no ? kv('رقم فاتورة المورد', h('span', { class: 'num' }, doc.ref_no)) : null,
        kv('الدفع', PAY_LABEL[doc.pay_mode] || doc.pay_mode),
        doc.reason ? kv('السبب', REASON_LABEL[doc.reason] || doc.reason) : null,
        doc.due_date ? kv('الاستحقاق', h('span', { class: 'num' }, formatDate(doc.due_date))) : null,
        doc.notes ? kv('ملاحظات', doc.notes) : null)),
      h('section', { class: 'card' },
        h('table', { class: 'mini' },
          h('thead', {}, h('tr', {},
            h('th', {}, 'المادة'), h('th', {}, 'الانتهاء'), h('th', { class: 'end' }, 'الكمية'),
            isSale ? null : h('th', { class: 'end' }, 'بونص'),
            h('th', { class: 'end' }, isSale ? 'السعر' : 'سعر الشراء'),
            h('th', { class: 'end' }, 'خصم'), h('th', { class: 'end' }, 'المجموع'), h('th', {}))),
          h('tbody', {}, ...doc.lines.map((l) => h('tr', {},
            h('td', { class: 'ltr' }, l.item_name),
            h('td', { class: 'num' }, formatDate(l.expiry)),
            h('td', { class: 'end num' }, l.qty_text, l.unit ? ` ${UNIT_LABEL[l.unit]}` : ''),
            isSale ? null : h('td', { class: 'end num' }, l.bonus_base || ''),
            h('td', { class: 'end num' }, money(l.price_fils)),
            h('td', { class: 'end num' }, l.discount_pct ? `${l.discount_pct}%` : ''),
            h('td', { class: 'end num' }, money(isSale ? l.total_fils : l.net_fils)),
            h('td', {}, h('button', { class: 'btn small', type: 'button', title: 'الرصيد المتبقي من المادة الآن وتشغيلاتها', onclick: () => showStock(l.item_id) }, 'الرصيد'))))))),
      h('div', { class: 'totals', style: 'max-width:340px;margin-inline-start:auto' },
        row('المجموع', money(doc.gross_fils)),
        doc.line_discount_fils ? row('خصم السطور', money(doc.line_discount_fils)) : null,
        doc.invoice_discount_fils ? row(doc.invoice_discount_fils < 0 ? 'زيادة على الفاتورة' : 'خصم الفاتورة', money(Math.abs(doc.invoice_discount_fils))) : null,
        row(isSale ? 'منها ضريبة' : 'الضريبة', money(doc.tax_fils)),
        row('النهائي', money(doc.total_fils), 'grand'),
        ...doc.payments.map((p) => row(PAY_LABEL[p.method] || p.method, money(p.amount_fils))))));
  document.addEventListener('keydown', onKey);
  setChildren(root, h('div', { class: 'scrim', onclick: close }), drawer);
}

// قائمة مستندات مع بحث وفلتر تاريخ. تعيد دالة لإعادة التحميل.
export function documentList(container, { types }) {
  const state = { q: '', from: '', to: '', type: '', user: '', party: '', pay: '', offset: 0 };
  const search = h('input', { type: 'search', placeholder: 'ابحث برقم السند أو رقم الفاتورة أو الاسم', autocomplete: 'off' });
  const from = h('input', { type: 'date', 'aria-label': 'من تاريخ', style: 'width:auto' });
  const to = h('input', { type: 'date', 'aria-label': 'إلى تاريخ', style: 'width:auto' });
  const typeSelect = types.length > 1
    ? h('select', { 'aria-label': 'النوع' }, h('option', { value: '' }, 'كل الأنواع'), ...types.map(([value, label]) => h('option', { value }, label)))
    : null;
  // فلاتر إضافية: المستخدم، العميل أو الحساب، طريقة الدفع.
  const userIn = h('input', { type: 'search', placeholder: 'المستخدم', 'aria-label': 'اسم المستخدم', style: 'width:130px' });
  const partyIn = h('input', { type: 'search', placeholder: 'العميل / الحساب', 'aria-label': 'اسم العميل', style: 'width:150px' });
  const paySelect = h('select', { 'aria-label': 'طريقة الدفع', style: 'width:auto' }, h('option', { value: '' }, 'كل طرق الدفع'),
    ...['cash', 'card', 'cliq', 'wallet', 'credit', 'insurance', 'split'].map((m) => h('option', { value: m }, PAY_LABEL[m])));
  const summary = h('div', { class: 'muted' });
  const wrap = h('div', { class: 'table-wrap' });
  const pager = h('div', { class: 'pager' });
  const showParty = types.some(([t]) => t !== 'sale');

  container.append(h('div', { class: 'toolbar' }, h('div', { class: 'search' }, search), typeSelect, from, to, userIn, partyIn, paySelect), summary, wrap, pager);

  async function load() {
    const params = new URLSearchParams({ type: state.type || types.map(([t]) => t).join(','), limit: PAGE, offset: state.offset });
    for (const k of ['q', 'from', 'to', 'user', 'party', 'pay']) if (state[k]) params.set(k, state[k]);
    let res;
    try {
      res = await api.get(`/api/documents?${params}`);
    } catch (err) {
      return toast(err.message, 'error');
    }
    setChildren(summary, res.total
      ? h('span', {}, h('b', { class: 'num' }, res.total), ' مستند بمجموع ', h('b', { class: 'num' }, money(res.total_fils)), res.restricted ? ' (مبيعات ورديتك الحالية فقط؛ لفاتورة أقدم اكتب رقمها كاملاً)' : '')
      : res.restricted ? 'تظهر لك مبيعات ورديتك الحالية فقط. لفاتورة أقدم (للمرتجع) اكتب رقمها كاملاً في البحث.' : '');
    summary.style.margin = res.total ? '0 0 8px' : '0';
    if (!res.rows.length) {
      setChildren(wrap, h('div', { class: 'empty' },
        h('h2', {}, state.q || state.from || state.to || state.type ? 'لا مستندات مطابقة' : 'لا مستندات بعد'),
        h('p', {}, state.q || state.from || state.to || state.type ? 'غيّر البحث أو التاريخ.' : 'تظهر هنا المستندات بعد حفظها.')));
    } else {
      setChildren(wrap, h('table', { class: 'grid' },
        h('thead', {}, h('tr', {},
          h('th', {}, 'رقم السند'), h('th', {}, 'التاريخ'), h('th', {}, 'النوع'),
          h('th', {}, showParty ? 'المورد أو الحساب' : 'الحساب'),
          showParty ? h('th', { class: 'hide-sm' }, 'فاتورة المورد') : null,
          h('th', {}, 'الدفع'), h('th', { class: 'end hide-sm' }, 'السطور'), h('th', { class: 'end' }, 'النهائي'))),
        h('tbody', {}, ...res.rows.map((r) => h('tr', { tabIndex: 0, onclick: () => openDocument(r.id), onkeydown: (e) => { if (e.key === 'Enter') openDocument(r.id); } },
          h('td', { class: 'num' }, h('b', {}, r.number), r.legacy ? h('span', { class: 'tag info', style: 'margin-inline-start:6px' }, 'أرشيف') : null),
          h('td', { class: 'num' }, formatDate(r.doc_date)),
          h('td', {}, r.type_label, r.stock_in_kind === 'loan' ? h('span', { class: 'tag info', style: 'margin-inline-start:6px' }, 'إعارة') : null),
          h('td', {}, r.supplier_name || r.party_name || h('span', { class: 'muted' }, '—')),
          showParty ? h('td', { class: 'num hide-sm' }, r.ref_no || '') : null,
          h('td', {}, PAY_LABEL[r.pay_mode] || r.pay_mode),
          h('td', { class: 'end num hide-sm' }, r.line_count),
          h('td', { class: 'end num' }, h('b', {}, money(r.total_fils)))))),
        // المجاميع على كل نتائج الفلتر الحالي (لا الصفحة المعروضة فقط)، مفصّلة حسب نوع المستند.
        h('tfoot', {},
          res.total > res.rows.length ? h('tr', {}, h('td', { colSpan: showParty ? 7 : 6 }, `مجموع الصفحة المعروضة (${res.rows.length} مستنداً)`), h('td', { class: 'end num' }, money(res.rows.reduce((n, r) => n + r.total_fils, 0)))) : null,
          ...(res.by_type || []).map((t) => h('tr', { class: 'sum' }, h('td', { colSpan: showParty ? 7 : 6 }, `مجموع ${t.type_label} في الفلتر (${t.count.toLocaleString('en')} مستنداً)`), h('td', { class: 'end num' }, h('b', {}, money(t.total_fils))))))));
    }
    const shown = Math.min(res.total, state.offset + PAGE);
    pager.hidden = res.total <= PAGE;
    setChildren(pager, 
      h('span', {}, 'عرض ', h('span', { class: 'num' }, `${state.offset + 1}–${shown}`), ' من ', h('span', { class: 'num' }, res.total)),
      h('div', { class: 'spacer' }),
      h('button', { class: 'btn small', disabled: state.offset === 0, onclick: () => { state.offset = Math.max(0, state.offset - PAGE); load(); } }, 'السابق'),
      h('button', { class: 'btn small', disabled: shown >= res.total, onclick: () => { state.offset += PAGE; load(); } }, 'التالي'));
  }

  const change = () => { state.offset = 0; load(); };
  search.addEventListener('input', debounce(() => { state.q = search.value.trim(); change(); }));
  from.addEventListener('change', () => { state.from = from.value; change(); });
  to.addEventListener('change', () => { state.to = to.value; change(); });
  typeSelect?.addEventListener('change', () => { state.type = typeSelect.value; change(); });
  userIn.addEventListener('change', () => { state.user = userIn.value.trim(); change(); });
  partyIn.addEventListener('change', () => { state.party = partyIn.value.trim(); change(); });
  paySelect.addEventListener('change', () => { state.pay = paySelect.value; change(); });
  load();
  reloadVisibleList = load;
  return load;
}

// صفحة كشف الفواتير: كل الأنواع.
export async function invoicesPage(view) {
  view.append(h('div', { class: 'page-head' }, h('h1', {}, 'كشف الفواتير')));
  documentList(view, {
    types: [['sale', 'فاتورة مبيعات'], ['purchase', 'فاتورة مشتريات'], ['stock_in', 'سند إدخال'],
      ['sale_return', 'مرتجع بيع'], ['purchase_return', 'مرتجع شراء'], ['stock_out', 'سند إخراج'], ['dispose', 'سند إتلاف'], ['stocktake', 'سند جرد']],
  });
  return () => document.getElementById('drawer-root').replaceChildren();
}
