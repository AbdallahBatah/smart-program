import { api, lookups, refreshLookups } from '../api.js';
import { h, money, formatDate, toast, setChildren, promptDialog, chooseOption, crudToolbar } from '../ui.js';
import { parseSaleQty } from '../docs-calc.js';
import { itemPicker } from '../item-picker.js';
import { openDocument, PAY_LABEL } from './documents.js';

const TYPES = [
  ['sale_return', 'مرتجع بيع'], ['purchase_return', 'مرتجع شراء'], ['stock_out', 'سند إخراج'], ['dispose', 'سند إتلاف'],
];
const SAVED_TEXT = {
  sale_return: 'رجعت الكميات إلى المخزون. رُدّ المبلغ للزبون بالطريقة المختارة.',
  purchase_return: 'خرجت الكميات من المخزون وسُجّل المرتجع على المورد.',
  stock_out: 'خرجت الكميات من المخزون بالكلفة.',
  dispose: 'خرجت الكميات المتلفة من المخزون بالكلفة.',
};
let type = 'sale_return';

export async function vouchersPage(view) {
  if (window.__DEMO__) {
    view.append(h('div', { class: 'page-head' }, h('h1', {}, 'المرتجعات والسندات')),
      h('div', { class: 'empty card' }, h('h2', {}, 'هذه الشاشة في البرنامج الفعلي'),
        h('p', {}, 'مرتجع البيع والشراء وسند الإخراج والإتلاف تعمل في البرنامج على Replit. النسخة التجريبية تعرض البيع والمشتريات والمواد فقط.')));
    return null;
  }
  let reasons = { stock_out: {}, dispose: {} };
  try {
    reasons = await api.get('/api/voucher-reasons');
  } catch (err) {
    toast(err.message, 'error');
  }

  const body = h('div');
  const tabs = h('div', { class: 'seg', role: 'group', 'aria-label': 'نوع السند' });
  const crud = crudToolbar({
    new: { title: 'سند جديد من النوع المختار', run: () => { draw(); toast('بدأ سند جديد.', 'info'); } },
    edit: { disabled: true, title: 'المرتجعات والسندات لا تُعدَّل: احذف السند من كشف الفواتير وأدخله من جديد' },
    delete: { disabled: true, title: 'افتح السند المحفوظ من كشف الفواتير ثم اضغط «حذف»' },
    save: { key: 'Ctrl+S', run: () => saveCurrent?.() },
    cancel: { title: 'إلغاء ما أُدخل والبدء من جديد', run: () => { draw(); toast('أُلغي ما أُدخل ولم يُحفظ شيء.', 'info'); } },
  });
  view.append(h('div', { class: 'page-head' }, h('h1', {}, 'المرتجعات والسندات'), h('div', { class: 'spacer' }), tabs),
    h('div', { class: 'crud-bar' }, crud.el), body);

  function drawTabs() {
    setChildren(tabs, ...TYPES.map(([value, label]) =>
      h('button', { type: 'button', 'aria-pressed': String(type === value), onclick: () => { type = value; draw(); } }, label)));
  }

  // حقل مورد مع إضافة سريعة.
  function supplierField() {
    const list = h('datalist', { id: 'voucher-suppliers' });
    const fill = () => setChildren(list, ...lookups.suppliers.filter((s) => s.is_active).map((s) => h('option', { value: s.name })));
    fill();
    const input = h('input', { type: 'text', list: 'voucher-suppliers', placeholder: 'اكتب للبحث', autocomplete: 'off' });
    const add = h('button', {
      class: 'btn', type: 'button', title: 'جديد', 'aria-label': 'إضافة جهة جديدة',
      onclick: async () => {
        const created = await promptDialog({ title: 'مورد أو صيدلية جديدة', label: 'الاسم', value: input.value.trim(), saveLabel: 'إضافة', save: (name) => api.post('/api/suppliers', { name }) });
        if (!created) return;
        await refreshLookups();
        fill();
        input.value = created.name;
      },
    }, '+');
    return {
      el: h('div', { class: 'with-add' }, input, list, add),
      id() {
        const text = input.value.trim().toLowerCase();
        if (!text) return null;
        return lookups.suppliers.find((s) => s.name.toLowerCase() === text)?.id;
      },
    };
  }

  async function pickLot(item, { allowExpired }) {
    const now = new Date().toISOString().slice(0, 10);
    const lots = item.lots.filter((l) => allowExpired || !l.expiry || l.expiry >= now);
    if (!lots.length) {
      toast(item.lots.length ? `كل رصيد «${item.name}» منتهي الصلاحية. أخرجه بسند إتلاف.` : `لا رصيد للمادة «${item.name}».`, 'warning');
      return null;
    }
    if (lots.length === 1) return lots[0];
    return chooseOption({
      title: item.name, message: 'اختر التشغيلة.',
      options: lots.map((l) => ({
        value: l,
        cells: [h('td', { class: 'num' }, `انتهاء ${formatDate(l.expiry)}`, l.expiry && l.expiry < now ? h('span', { class: 'tag bad', style: 'margin-inline-start:6px' }, 'منتهي') : null),
          h('td', { class: 'end num' }, `رصيد ${l.qty_text}`), h('td', { class: 'end num' }, h('b', {}, money(l.sale_fils)))],
      })),
    });
  }

  async function saved(doc) {
    toast(`حُفظ ${doc.type_label} ${doc.number}`);
    draw();
    openDocument(doc.id, { saved: { title: `حُفظ ${doc.type_label} ${doc.number}`, text: SAVED_TEXT[doc.type] } });
  }

  // ---------- مرتجع بيع ----------
  function drawSaleReturn() {
    let source = null;
    let free = [];
    const number = h('input', { type: 'text', class: 'ltr num', placeholder: 'SAL-000123 أو 123', autocomplete: 'off' });
    const pay = h('select', { 'aria-label': 'طريقة رد المبلغ' }, ...['cash', 'card', 'cliq', 'wallet', 'credit'].map((m) => h('option', { value: m }, PAY_LABEL[m])));
    const party = h('input', { type: 'text', placeholder: 'اسم الحساب (للذمم)' });
    const notes = h('input', { type: 'text', placeholder: 'سبب الإرجاع' });
    const area = h('div');
    const picker = itemPicker({
      placeholder: 'مرتجع بدون فاتورة: امسح الباركود أو اكتب اسم المادة',
      onPick: async (item) => {
        const lot = await pickLot(item, { allowExpired: true });
        if (!lot) return;
        source = null;
        free.push({ item, lot, qty: '1' });
        drawLines();
      },
    });

    async function loadSale() {
      const text = number.value.trim();
      if (!text) return number.focus();
      try {
        const res = await api.get(`/api/documents?type=sale&limit=5&q=${encodeURIComponent(text)}`);
        const hit = res.rows.find((r) => r.number.toLowerCase() === text.toLowerCase() || String(Number(r.number.replace(/\D/g, ''))) === text) || res.rows[0];
        if (!hit) return toast(`لا توجد فاتورة بيع تطابق «${text}».`, 'error');
        source = await api.get(`/api/documents/${hit.id}`);
        source.lines.forEach((l) => (l.ret = ''));
        free = [];
        drawLines();
        toast(`حُمّلت الفاتورة ${source.number}. اكتب الكمية المرتجعة لكل مادة.`, 'info');
      } catch (err) {
        toast(err.message, 'error');
      }
    }
    number.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); loadSale(); } });

    function drawLines() {
      if (source) {
        setChildren(area, h('section', { class: 'card' },
          h('h3', {}, `فاتورة ${source.number}`, source.legacy ? h('span', { class: 'tag info', style: 'margin-inline-start:8px' }, 'أرشيف') : null,
            h('span', { class: 'muted', style: 'font-weight:400;margin-inline-start:10px' }, `${formatDate(source.doc_date)} | ${money(source.total_fils)}`)),
          h('table', { class: 'lines' },
            h('thead', {}, h('tr', {}, h('th', {}, 'المادة'), h('th', { class: 'end' }, 'المباع'), h('th', { class: 'end' }, 'أُرجع سابقاً'), h('th', { class: 'end' }, 'المدفوع'), h('th', {}, 'الكمية المرتجعة'))),
            h('tbody', {}, ...source.lines.map((l) => {
              const input = h('input', { type: 'text', inputMode: 'decimal', class: 'num ltr w-qty', placeholder: '0', 'aria-label': `الكمية المرتجعة من ${l.item_name}`, disabled: l.returned_base >= l.qty_base });
              input.addEventListener('input', () => { l.ret = input.value; });
              return h('tr', {},
                h('td', {}, h('div', { class: 'item-name ltr' }, l.item_name), h('div', { class: 'item-sub num' }, `انتهاء ${formatDate(l.expiry)}`)),
                h('td', { class: 'end num' }, l.qty_text, l.unit ? (l.unit === 'strip' ? ' شريط' : ' حبة') : ''),
                h('td', { class: 'end num' }, l.returned_base ? (l.returned_base >= l.qty_base ? 'الكل' : l.returned_base) : '—'),
                h('td', { class: 'end num' }, money(l.total_fils)),
                h('td', {}, input));
            })))));
      } else if (free.length) {
        setChildren(area, h('section', { class: 'card' }, h('h3', {}, 'مرتجع بدون فاتورة'),
          h('table', { class: 'lines' },
            h('thead', {}, h('tr', {}, h('th', {}, 'المادة'), h('th', {}, 'الكمية'), h('th', { class: 'end' }, 'سعر العلبة'), h('th', {}))),
            h('tbody', {}, ...free.map((l) => {
              const input = h('input', { type: 'text', inputMode: 'decimal', class: 'num ltr w-qty', value: l.qty, 'aria-label': 'الكمية' });
              input.addEventListener('input', () => { l.qty = input.value; });
              return h('tr', {},
                h('td', {}, h('div', { class: 'item-name ltr' }, l.item.name), h('div', { class: 'item-sub num' }, `انتهاء ${formatDate(l.lot.expiry)}`)),
                h('td', {}, input), h('td', { class: 'end num', style: 'padding-top:12px' }, money(l.lot.sale_fils)),
                h('td', {}, h('button', { class: 'x', type: 'button', 'aria-label': `حذف ${l.item.name}`, onclick: () => { free = free.filter((x) => x !== l); drawLines(); } }, '×')));
            })))));
      } else {
        setChildren(area, h('div', { class: 'empty card' }, h('h2', {}, 'حدد ما سيُرجع'),
          h('p', {}, 'اكتب رقم فاتورة البيع واضغط «تحميل» لاختيار المواد منها، أو أضف المواد مباشرة لمرتجع بدون فاتورة.')));
      }
    }

    async function save() {
      const payload = { pay_mode: pay.value, party_name: party.value, notes: notes.value };
      if (source) {
        payload.source_id = source.id;
        payload.lines = source.lines.filter((l) => parseSaleQty(l.ret)).map((l) => ({ source_line_id: l.id, qty: l.ret }));
        if (!payload.lines.length) return toast('اكتب الكمية المرتجعة لمادة واحدة على الأقل.', 'error');
      } else {
        payload.lines = free.map((l) => ({ item_id: l.item.id, lot_id: l.lot.id, qty: l.qty }));
        if (!payload.lines.length) return toast('حمّل فاتورة أو أضف مادة أولاً.', 'error');
      }
      try {
        saved(await api.post('/api/sale-returns', payload));
      } catch (err) {
        toast(err.message, 'error');
      }
    }

    setChildren(body,
      h('section', { class: 'card' }, h('div', { class: 'fields' },
        h('div', { class: 'field w6' }, h('label', {}, 'رقم فاتورة البيع'), h('div', { class: 'with-add' }, number, h('button', { class: 'btn', type: 'button', onclick: loadSale }, 'تحميل'))),
        h('div', { class: 'field w3' }, h('label', {}, 'رد المبلغ'), pay),
        h('div', { class: 'field w3' }, h('label', {}, 'الحساب'), party),
        h('div', { class: 'field w6' }, h('label', {}, 'أو'), picker.el),
        h('div', { class: 'field w6' }, h('label', {}, 'ملاحظات'), notes))),
      area,
      h('div', { style: 'margin-top:12px' }, h('button', { class: 'btn primary', type: 'button', onclick: save }, 'حفظ المرتجع', h('kbd', {}, 'Ctrl+S'))));
    drawLines();
    number.focus();
    return save;
  }

  // ---------- مرتجع شراء، سند إخراج، سند إتلاف ----------
  function drawStockVoucher() {
    let lines = [];
    const supplier = supplierField();
    const reason = h('select', { 'aria-label': 'سبب السند' }, h('option', { value: '' }, 'اختر السبب'),
      ...Object.entries(reasons[type] || {}).map(([value, label]) => h('option', { value }, label)));
    const pay = h('select', { 'aria-label': 'تسوية المرتجع' }, h('option', { value: 'credit' }, 'يُخصم من ذمة المورد'), h('option', { value: 'cash' }, 'استرداد نقدي'));
    const notes = h('input', { type: 'text' });
    const tbody = h('tbody');
    const totalBox = h('b', { class: 'num' }, '0.000');
    const wrap = h('div');
    const picker = itemPicker({
      placeholder: 'امسح الباركود أو اكتب اسم المادة ثم Enter',
      onPick: async (item) => {
        const lot = await pickLot(item, { allowExpired: true });
        if (!lot) return;
        lines.push({ item, lot, qty: '1' });
        drawLines();
      },
    });
    const perBox = (item) => Math.max(1, item.strips_per_box) * Math.max(1, item.pills_per_strip);
    const value = (l) => {
      const q = parseSaleQty(l.qty);
      return q ? Math.round((l.lot.cost_fils * (q.boxes * perBox(l.item) + q.units)) / perBox(l.item)) : 0;
    };

    function drawLines() {
      if (!lines.length) {
        setChildren(wrap, h('div', { class: 'pos-empty' }, 'أضف المواد التي ستخرج من المخزون. القيمة تُحسب بكلفة التشغيلة.'));
        totalBox.textContent = '0.000';
        return;
      }
      setChildren(tbody, ...lines.map((l) => {
        const cell = h('td', { class: 'end num line-total' }, money(value(l)));
        const input = h('input', { type: 'text', inputMode: 'decimal', class: 'num ltr w-qty', value: l.qty, 'aria-label': 'الكمية' });
        input.addEventListener('input', () => { l.qty = input.value; cell.textContent = money(value(l)); totalBox.textContent = money(lines.reduce((s, x) => s + value(x), 0)); });
        return h('tr', {},
          h('td', {}, h('div', { class: 'item-name ltr' }, l.item.name), h('div', { class: 'item-sub num' }, `انتهاء ${formatDate(l.lot.expiry)}  |  الرصيد ${l.lot.qty_text}`)),
          h('td', {}, input), h('td', { class: 'end num', style: 'padding-top:12px' }, money(l.lot.cost_fils)), cell,
          h('td', {}, h('button', { class: 'x', type: 'button', 'aria-label': `حذف ${l.item.name}`, onclick: () => { lines = lines.filter((x) => x !== l); drawLines(); } }, '×')));
      }));
      setChildren(wrap, h('table', { class: 'lines' },
        h('thead', {}, h('tr', {}, h('th', {}, 'المادة'), h('th', {}, 'الكمية'), h('th', { class: 'end' }, 'كلفة العلبة'), h('th', { class: 'end' }, 'القيمة'), h('th', {}))), tbody));
      totalBox.textContent = money(lines.reduce((s, x) => s + value(x), 0));
    }

    async function save() {
      const sid = supplier.id();
      if (sid === undefined) return toast('الجهة غير معرّفة. اخترها من القائمة أو أضفها بزر +', 'error');
      if (!lines.length) return toast('أضف مادة واحدة على الأقل.', 'error');
      try {
        saved(await api.post('/api/stock-vouchers', {
          type, supplier_id: sid, reason: reason.value, pay_mode: pay.value, notes: notes.value,
          lines: lines.map((l) => ({ item_id: l.item.id, lot_id: l.lot.id, qty: l.qty })),
        }));
      } catch (err) {
        toast(err.message, 'error');
      }
    }

    const isReturn = type === 'purchase_return';
    setChildren(body,
      h('section', { class: 'card' }, h('div', { class: 'fields' },
        isReturn ? null : h('div', { class: 'field' }, h('label', {}, 'سبب السند', h('span', { class: 'req' }, ' *')), reason),
        type === 'dispose' ? null : h('div', { class: 'field w6' }, h('label', {}, isReturn ? 'المورد' : 'الصيدلية أو الجهة (للإعارة)', isReturn ? h('span', { class: 'req' }, ' *') : null), supplier.el),
        isReturn ? h('div', { class: 'field' }, h('label', {}, 'التسوية'), pay) : null,
        h('div', { class: 'field w6' }, h('label', {}, 'ملاحظات'), notes))),
      h('section', { class: 'card' }, h('div', { style: 'margin-bottom:10px' }, picker.el), wrap),
      h('div', { class: 'doc-foot' },
        h('div', {}, h('button', { class: 'btn primary', type: 'button', onclick: save }, 'حفظ السند', h('kbd', {}, 'Ctrl+S'))),
        h('div', { class: 'totals' }, h('div', { class: 'row grand' }, h('span', {}, isReturn ? 'القيمة قبل الضريبة' : 'القيمة بالكلفة'), totalBox))));
    drawLines();
    picker.focus();
    return save;
  }

  let saveCurrent = null;
  function draw() {
    drawTabs();
    saveCurrent = type === 'sale_return' ? drawSaleReturn() : drawStockVoucher();
  }
  function onKey(e) {
    if (document.querySelector('dialog[open]') || document.getElementById('drawer-root').childElementCount) return;
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') { e.preventDefault(); saveCurrent?.(); }
  }
  document.addEventListener('keydown', onKey);
  draw();
  return () => {
    document.removeEventListener('keydown', onKey);
    document.getElementById('drawer-root').replaceChildren();
  };
}
