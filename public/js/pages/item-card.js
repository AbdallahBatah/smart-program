import { api, lookups, refreshLookups } from '../api.js';
import { showItemInfo } from '../ai-tools.js';
import { mergeItem } from '../stock-tools.js';
import { printLabels } from '../labels.js';
import { h, money, formatDate, toast, confirmDialog, promptDialog, debounce, setChildren, crudToolbar } from '../ui.js';
import { toFils, fromFils, suggestSalePrice, suggestRetailPrices, marginPct } from '../pricing.js';
import { editLot, openMovements } from './item-tools.js';

const root = () => document.getElementById('drawer-root');
let activeDestroy = null;

// حقل اختيار من قائمة معرّفة مع بحث بالكتابة وزر إضافة سريع.
function combo({ list, value, placeholder, addTitle, addLabel, addPath }) {
  const id = `dl-${Math.random().toString(36).slice(2)}`;
  const datalist = h('datalist', { id });
  const fill = () => setChildren(datalist, ...list().map((o) => h('option', { value: o.name })));
  fill();
  const current = list().find((o) => o.id === value);
  const input = h('input', { type: 'text', list: id, placeholder, value: current ? current.name : '', autocomplete: 'off' });
  const add = h('button', {
    class: 'btn', type: 'button', title: addTitle, 'aria-label': addTitle,
    onclick: async () => {
      const created = await promptDialog({
        title: addTitle, label: addLabel, value: input.value.trim(), saveLabel: 'إضافة',
        save: (name) => api.post(addPath, { name }),
      });
      if (!created) return;
      await refreshLookups();
      fill();
      input.value = created.name;
      input.dispatchEvent(new Event('input', { bubbles: true }));
    },
  }, '+');
  return {
    el: h('div', { class: 'with-add' }, input, datalist, add),
    input,
    // يعيد المعرّف، أو null إذا كان الحقل فارغاً، أو undefined إذا كُتب اسم غير معرّف.
    id() {
      const text = input.value.trim();
      if (!text) return null;
      const match = list().find((o) => o.name.toLowerCase() === text.toLowerCase());
      return match ? match.id : undefined;
    },
  };
}

function field(label, control, { width = '', required = false, hint = '', name = '' } = {}) {
  return h('div', { class: `field ${width}`, dataset: name ? { field: name } : {} },
    h('label', {}, label, required ? h('span', { class: 'req' }, ' *') : null),
    control,
    hint ? h('div', { class: 'hint' }, hint) : null,
    h('div', { class: 'err' }));
}

const moneyInput = (fils) => h('input', { type: 'text', inputMode: 'decimal', class: 'num ltr', value: fils ? fromFils(fils) : '', placeholder: '0.000' });
const numberInput = (value, attrs = {}) => h('input', { type: 'number', class: 'num ltr', value: value ?? '', min: '0', ...attrs });
const checkbox = (label, checked) => {
  const input = h('input', { type: 'checkbox', checked: !!checked });
  return { input, el: h('label', { class: 'check' }, input, label) };
};

export async function openItemCard(itemId, { onSaved } = {}) {
  let item = null;
  if (itemId) {
    try {
      item = await api.get(`/api/items/${itemId}`);
    } catch (err) {
      toast(err.message, 'error');
      return;
    }
  }
  const isNew = !item;
  const roundStep = lookups.settings.price_round_fils || 10;
  let dirty = false;
  // هل عدّل المستخدم السعر بنفسه؟ إن لم يفعل نتابع تحديث الاقتراح تلقائياً.
  const manual = { sale: !isNew, strip: !isNew, pill: !isNew };
  let barcodes = item ? [...item.barcodes] : [];

  // الحقول
  const name = h('input', { type: 'text', class: 'ltr', value: item?.name ?? '', maxLength: 200, placeholder: 'PANADOL EXTRA 500MG 24 TAB' });
  const scientific = combo({
    list: () => lookups.scientific_names, value: item?.scientific_id, placeholder: 'اكتب للبحث',
    addTitle: 'اسم علمي جديد', addLabel: 'الاسم العلمي', addPath: '/api/scientific-names',
  });
  scientific.input.classList.add('ltr');
  const supplier = combo({
    list: () => lookups.suppliers.filter((s) => s.is_active || s.id === item?.supplier_id), value: item?.supplier_id, placeholder: 'اكتب للبحث',
    addTitle: 'مورد جديد', addLabel: 'اسم المورد أو الوكيل', addPath: '/api/suppliers',
  });
  const selectOf = (options, value, emptyLabel) =>
    h('select', {}, emptyLabel ? h('option', { value: '' }, emptyLabel) : null,
      ...options.map((o) => h('option', { value: o.id, selected: o.id === value }, o.name)));
  const category = selectOf(lookups.categories, item?.category_id, 'بدون تصنيف');
  const shelf = selectOf(lookups.shelves, item?.shelf_id, 'غير محدد');
  const tax = selectOf(lookups.taxes, item?.tax_id ?? lookups.taxes.find((t) => t.rate_pct === 4)?.id);

  const cost = moneyInput(item?.cost_fils);
  const sale = moneyInput(item?.sale_fils);
  const strips = numberInput(item?.strips_per_box ?? '', { min: '1', step: '1', placeholder: '1' });
  const pills = numberInput(item?.pills_per_strip ?? '', { min: '1', step: '1', placeholder: '1' });
  const stripPrice = moneyInput(item?.strip_fils);
  const pillPrice = moneyInput(item?.pill_fils);

  const reorder = numberInput(item?.reorder_level || '', { step: 'any', placeholder: '0' });
  const hasExpiry = checkbox('لها تاريخ انتهاء', item ? item.has_expiry : true);
  const discountable = checkbox('خاضعة للخصم', item ? item.is_discountable : true);
  const controlled = checkbox('دواء مراقب (تنبيه عند البيع)', item?.is_controlled);
  const service = checkbox('مادة خدمات (بلا مخزون)', item?.is_service);
  const active = checkbox('مادة فعّالة', item ? item.is_active : true);

  const commission = numberInput(item?.commission_pct || '', { step: 'any', max: '100', placeholder: '0' });
  const points = numberInput(item?.points || '', { step: '1', placeholder: '0' });
  const offerPrice = moneyInput(item?.offer_fils);
  const offerFrom = h('input', { type: 'date', value: item?.offer_from ?? '' });
  const offerTo = h('input', { type: 'date', value: item?.offer_to ?? '' });
  const usage = h('input', { type: 'text', value: item?.usage_notes ?? '' });
  const notes = h('textarea', { rows: 2, value: item?.notes ?? '' });

  // تركيبة السعر
  const build = h('div', { class: 'price-build', 'aria-live': 'polite' });
  const priceNote = h('div', { class: 'price-note muted' });
  const currentTax = () => lookups.taxes.find((t) => String(t.id) === tax.value);

  function renderPrice() {
    const t = currentTax();
    const c = toFils(cost.value) || 0;
    const s = toFils(sale.value) || 0;
    const net = s / (1 + t.rate_pct / 100);
    const taxAmount = Math.round(s - net);
    const profit = Math.round(net - c);
    const pct = marginPct(c, s, t.rate_pct);
    const step = (label, value, cls = '') => h('div', { class: `step ${cls}` }, h('small', {}, label), h('b', { class: 'num' }, value));
    build.classList.add('cost-col');
    setChildren(build, 
      step('التكلفة', money(c)), h('div', { class: 'op' }, '+'),
      step(`الضريبة ${t.rate_pct}%`, s ? money(taxAmount) : '—'), h('div', { class: 'op' }, '+'),
      step(pct === null ? 'الربح' : `الربح ${pct.toFixed(1)}%`, c && s ? money(profit) : '—'), h('div', { class: 'op' }, '='),
      step('سعر البيع شامل الضريبة', s ? money(s) : '—', 'total')
    );

    const suggested = suggestSalePrice(c, t, roundStep);
    priceNote.className = 'price-note muted';
    priceNote.replaceChildren();
    if (c && s && profit < 0) {
      priceNote.className = 'price-note warn';
      priceNote.textContent = 'سعر البيع أقل من التكلفة بعد استخراج الضريبة.';
    } else if (suggested && suggested !== s) {
      priceNote.append(
        `السعر المقترح حسب قاعدة ${t.name}: `, h('b', { class: 'num' }, money(suggested)), ' ',
        h('button', { class: 'btn small', type: 'button', onclick: () => { sale.value = fromFils(suggested); manual.sale = false; syncRetail(); renderPrice(); markDirty(); } }, 'اعتماد المقترح')
      );
    } else if (!suggested && t.price_method === 'none') {
      priceNote.textContent = 'هذه الفئة بلا قاعدة اقتراح، يُكتب سعر البيع يدوياً.';
    }
  }

  function syncSale() {
    if (manual.sale) return;
    const suggested = suggestSalePrice(toFils(cost.value) || 0, currentTax(), roundStep);
    if (suggested) sale.value = fromFils(suggested);
  }

  function syncRetail() {
    const s = toFils(sale.value) || 0;
    const nStrips = Number(strips.value) || 1;
    const nPills = Number(pills.value) || 1;
    const r = suggestRetailPrices(s, nStrips, nPills, roundStep);
    stripPrice.disabled = nStrips <= 1;
    pillPrice.disabled = nPills <= 1;
    if (nStrips <= 1) stripPrice.value = '';
    else if (!manual.strip && s) stripPrice.value = fromFils(r.strip_fils);
    if (nPills <= 1) pillPrice.value = '';
    else if (!manual.pill && s) pillPrice.value = fromFils(r.pill_fils);
  }

  cost.addEventListener('input', () => { syncSale(); syncRetail(); renderPrice(); });
  tax.addEventListener('change', () => { syncSale(); syncRetail(); renderPrice(); });
  sale.addEventListener('input', () => { manual.sale = true; syncRetail(); renderPrice(); });
  strips.addEventListener('input', syncRetail);
  pills.addEventListener('input', syncRetail);
  stripPrice.addEventListener('input', () => { manual.strip = true; });
  pillPrice.addEventListener('input', () => { manual.pill = true; });

  // الباركودات
  const chips = h('div', { class: 'chips' });
  const barcodeInput = h('input', { type: 'text', class: 'ltr num', placeholder: 'امسح الباركود أو اكتبه ثم Enter', autocomplete: 'off' });
  function renderChips() {
    setChildren(chips, ...barcodes.map((b) =>
      h('span', { class: 'chip' }, h('span', { class: 'num' }, b),
        h('button', { type: 'button', 'aria-label': `حذف الباركود ${b}`, onclick: () => { barcodes = barcodes.filter((x) => x !== b); renderChips(); markDirty(); } }, '×'))));
  }
  function addBarcode() {
    const value = barcodeInput.value.trim();
    if (!value) return;
    if (!barcodes.includes(value)) barcodes.push(value);
    barcodeInput.value = '';
    renderChips();
    markDirty();
  }
  barcodeInput.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') { e.preventDefault(); addBarcode(); }
  });
  renderChips();

  // البدائل (للمادة المحفوظة فقط)
  const altBody = h('tbody');
  const altSearch = h('input', { type: 'search', class: 'ltr', placeholder: 'ابحث عن مادة لإضافتها بديلاً' });
  const altResults = h('div', { class: 'chips' });
  function renderAlternatives(list) {
    if (!list.length) {
      setChildren(altBody, h('tr', {}, h('td', { colSpan: 5, class: 'muted' }, 'لا بدائل بعد. حدّد الاسم العلمي لتظهر البدائل تلقائياً، أو أضف بديلاً يدوياً.')));
      return;
    }
    const setKind = async (altId, kind) => {
      try {
        renderAlternatives(await api.put(`/api/items/${item.id}/alternatives/${altId}`, { kind }));
      } catch (err) {
        toast(err.message, 'error');
      }
    };
    setChildren(altBody, ...list.map((a) =>
      h('tr', { class: a.excluded ? 'excluded' : '' },
        h('td', { class: 'ltr' }, a.name),
        h('td', { class: 'end num' }, money(a.sale_fils)),
        h('td', { class: 'end num' }, a.stock_text),
        h('td', {}, h('span', { class: `tag ${a.source === 'manual' ? 'info' : 'ok'}` }, a.source === 'manual' ? 'يدوي' : 'نفس الاسم العلمي')),
        h('td', { class: 'end' },
          a.source === 'manual'
            ? h('button', { class: 'btn small', type: 'button', onclick: () => setKind(a.id, 'reset') }, 'إزالة')
            : a.excluded
              ? h('button', { class: 'btn small', type: 'button', onclick: () => setKind(a.id, 'reset') }, 'إرجاع')
              : h('button', { class: 'btn small', type: 'button', onclick: () => setKind(a.id, 'exclude') }, 'استبعاد')))));
  }
  altSearch.addEventListener('input', debounce(async () => {
    const q = altSearch.value.trim();
    if (q.length < 2) return altResults.replaceChildren();
    try {
      const { rows } = await api.get(`/api/items?limit=8&q=${encodeURIComponent(q)}`);
      setChildren(altResults, ...rows.filter((r) => r.id !== item.id).map((r) =>
        h('button', {
          class: 'btn small ltr', type: 'button',
          onclick: async () => {
            try {
              renderAlternatives(await api.put(`/api/items/${item.id}/alternatives/${r.id}`, { kind: 'include' }));
              altSearch.value = '';
              altResults.replaceChildren();
            } catch (err) {
              toast(err.message, 'error');
            }
          },
        }, `+ ${r.name}`)));
    } catch (err) {
      toast(err.message, 'error');
    }
  }));

  // التخطيط
  const body = h('div', { class: 'drawer-body' },
    h('section', { class: 'card' }, h('h3', {}, 'التعريف'),
      h('div', { class: 'fields' },
        field('اسم المادة', name, { width: 'w8', required: true, name: 'name' }),
        field('الضريبة', tax, { required: true, name: 'tax_id' }),
        field('الاسم العلمي', scientific.el, { width: 'w6', name: 'scientific_id', hint: 'اختياري. تظهر البدائل تلقائياً للمواد بنفس الاسم العلمي' }),
        field('المورد أو الوكيل', supplier.el, { width: 'w6', name: 'supplier_id' }),
        field('التصنيف', category, { width: 'w6', name: 'category_id' }),
        field('موقع الرف', shelf, { width: 'w6', name: 'shelf_id' }))),

    h('section', { class: 'card' }, h('h3', {}, 'السعر'),
      h('div', { class: 'fields' },
        field('تكلفة العلبة قبل الضريبة', cost, { width: 'w6', name: 'cost_fils' }),
        field('سعر بيع العلبة شامل الضريبة', sale, { width: 'w6', required: true, name: 'sale_fils' })),
      build, priceNote),

    h('section', { class: 'card' }, h('h3', {}, 'البيع بالتجزئة'),
      h('div', { class: 'fields' },
        field('أشرطة في العلبة', strips, { width: 'w3', required: true, name: 'strips_per_box', hint: '1 إذا لا تُباع بالشريط' }),
        field('حبات في الشريط', pills, { width: 'w3', required: true, name: 'pills_per_strip', hint: '1 إذا لا تُباع بالحبة' }),
        field('سعر الشريط', stripPrice, { width: 'w3', name: 'strip_fils' }),
        field('سعر الحبة', pillPrice, { width: 'w3', name: 'pill_fils' })),
      item?.retail_unit_unknown
        ? h('div', { class: 'price-note warn' }, `منقولة من البرنامج القديم: العلبة ${item.pills_per_strip} وحدة تجزئة، ونوع الوحدة (شريط أو حبة) غير محدد وسعرها محسوب من سعر العلبة. عدّل الأعداد والأسعار عند معرفتها.`)
        : h('div', { class: 'price-note muted' }, 'الكمية 0.001 تعني وحدة تجزئة واحدة، و2.003 تعني علبتين و3 وحدات.')),

    h('section', { class: 'card', dataset: { field: 'barcodes' } }, h('h3', {}, 'الباركودات'),
      isNew ? null : h('div', { class: 'muted' }, 'الكود الداخلي: ', h('b', { class: 'num' }, item.code)),
      h('div', { class: 'with-add', style: 'margin-top:6px' }, barcodeInput,
        h('button', { class: 'btn', type: 'button', onclick: addBarcode }, 'إضافة')),
      chips,
      h('div', { class: 'err' }),
      isNew ? h('div', { class: 'hint muted', style: 'margin-top:6px' }, 'يولّد النظام كوداً داخلياً للمادة عند الحفظ، ويصلح للمواد التي ليس عليها باركود.') : null),

    h('section', { class: 'card' }, h('h3', {}, 'المخزون والتنبيهات'),
      h('div', { class: 'fields' },
        field('حد الطلب (بالعلب)', reorder, { width: 'w3', name: 'reorder_level', hint: 'تنبيه عند وصول الرصيد إليه' }),
        h('div', { class: 'field w8' }, h('div', { class: 'label' }, 'خصائص المادة'),
          h('div', { class: 'checks' }, active.el, hasExpiry.el, discountable.el, controlled.el, service.el)))),

    h('section', { class: 'card' }, h('h3', {}, 'العرض والعمولة والنقاط'),
      h('div', { class: 'fields' },
        field('سعر العرض', offerPrice, { name: 'offer_fils' }),
        field('من تاريخ', offerFrom, { name: 'offer_from' }),
        field('إلى تاريخ', offerTo, { name: 'offer_to' }),
        field('عمولة الموظف %', commission, { name: 'commission_pct' }),
        field('نقاط الولاء', points, { name: 'points' }))),

    h('section', { class: 'card' }, h('h3', {}, 'ملاحظات'),
      h('div', { class: 'fields' },
        field('طريقة الاستخدام', usage, { width: 'w12' }),
        field('ملاحظات داخلية', notes, { width: 'w12' }))),

    isNew ? null : h('section', { class: 'card' }, h('h3', {}, 'التشغيلات والرصيد: ', h('span', { class: 'num' }, item.stock_text)),
      item.lots.length
        ? h('table', { class: 'mini' },
            h('thead', {}, h('tr', {}, h('th', {}, 'الانتهاء'), h('th', { class: 'end' }, 'الكمية'), h('th', { class: 'end cost-col' }, 'التكلفة'), h('th', { class: 'end' }, 'سعر البيع'), h('th', {}))),
            h('tbody', {}, ...item.lots.map((l) => h('tr', {},
              h('td', { class: 'num' }, formatDate(l.expiry)),
              h('td', { class: 'end num' }, l.qty_text),
              h('td', { class: 'end num cost-col' }, money(l.cost_fils || 0)),
              h('td', { class: 'end num' }, money(l.sale_fils)),
              h('td', { class: 'end' }, h('button', {
                class: 'btn small', type: 'button', title: 'تعديل تاريخ الانتهاء وسعر البيع',
                onclick: async () => { if (await editLot(item, l)) { destroy(); openItemCard(item.id, { onSaved }); onSaved?.(item); } },
              }, 'تعديل'))))))
        : h('div', { class: 'muted' }, 'لا رصيد لهذه المادة. يدخل الرصيد من فاتورة المشتريات أو سند الإدخال.')),

    isNew ? null : h('section', { class: 'card' }, h('h3', {}, 'البدائل'),
      h('table', { class: 'mini' },
        h('thead', {}, h('tr', {}, h('th', {}, 'المادة'), h('th', { class: 'end' }, 'السعر'), h('th', { class: 'end' }, 'الرصيد'), h('th', {}, 'المصدر'), h('th', {}))),
        altBody),
      h('div', { style: 'margin-top:10px' }, altSearch), altResults)
  );
  if (!isNew) renderAlternatives(item.alternatives);

  const crud = crudToolbar({
    new: { title: 'تعريف مادة جديدة', run: async () => { if (await close()) openItemCard(null, { onSaved }); } },
    edit: { disabled: true, title: isNew ? 'املأ الحقول ثم احفظ' : 'الحقول قابلة للتعديل مباشرة: عدّل ثم اضغط «حفظ»' },
    delete: isNew ? { disabled: true, title: 'المادة لم تُحفظ بعد' } : { title: 'حذف المادة. التي لها حركات تُوقف ولا تُحذف', run: remove },
    save: { key: 'Ctrl+S', run: save },
    cancel: { title: 'إغلاق البطاقة بدون حفظ', run: close },
  });
  const saveBtn = { set disabled(v) { crud.set('save', { disabled: v }); } };
  const drawer = h('div', { class: 'drawer', role: 'dialog', 'aria-modal': 'true', 'aria-label': isNew ? 'مادة جديدة' : 'بطاقة المادة' },
    h('div', { class: 'drawer-head' },
      h('h2', {}, isNew ? 'مادة جديدة' : 'بطاقة المادة'),
      isNew ? null : h('span', { class: 'code num' }, item.code),
      h('div', { class: 'spacer' }),
      h('button', { class: 'btn ghost', type: 'button', onclick: close, 'aria-label': 'إغلاق' }, 'إغلاق', h('kbd', {}, 'Esc'))),
    h('div', { class: 'doc-toolbar' }, crud.el,
      h('div', { class: 'spacer' }),
      isNew ? null : h('button', { class: 'btn small', type: 'button', title: 'الاستعمالات والجرعة والتحذيرات وإرشاد المريض من المساعد الذكي', onclick: () => showItemInfo(item) }, 'معلومات المادة'),
      isNew ? null : h('button', { class: 'btn small', type: 'button', title: 'ملصقات باسم المادة والباركود والسعر وتاريخ الانتهاء', onclick: () => printLabels(item) }, 'طباعة باركود'),
      isNew ? null : h('button', { class: 'btn small', type: 'button', onclick: () => openMovements(item) }, 'حركة المادة'),
      isNew ? null : h('button', { class: 'btn small', type: 'button', title: 'للمادة المعرَّفة مرتين: تنقل أرصدتها وحركاتها إلى المادة الصحيحة', onclick: async () => { if (await mergeItem(item)) { destroy(); onSaved?.(null); } } }, 'دمج مع مادة')),
    body);
  const scrim = h('div', { class: 'scrim', onclick: close });

  function markDirty() { dirty = true; }
  // البحث عن بديل لا يُعد تعديلاً على المادة: البدائل تُحفظ فور اختيارها.
  const onEdit = (e) => { if (e.target !== altSearch) markDirty(); };
  body.addEventListener('input', onEdit);
  body.addEventListener('change', onEdit);

  function clearErrors() {
    drawer.querySelectorAll('.err').forEach((e) => (e.textContent = ''));
    drawer.querySelectorAll('.invalid').forEach((e) => e.classList.remove('invalid'));
  }
  function showError(fieldName, message) {
    const holder = fieldName && drawer.querySelector(`[data-field="${fieldName}"]`);
    if (!holder) return toast(message, 'error');
    holder.querySelector('.err').textContent = message;
    const control = holder.querySelector('input, select');
    control?.classList.add('invalid');
    holder.scrollIntoView({ block: 'center', behavior: 'smooth' });
    control?.focus({ preventScroll: true });
  }

  async function save() {
    clearErrors();
    addBarcode();
    // الاسم العلمي اختياري: فارغ يُحفظ بلا اسم علمي، واسم مكتوب غير معرَّف يُضاف تلقائياً بدل منع الحفظ.
    let scientificId = scientific.id();
    if (scientificId === undefined) {
      try {
        const created = await api.post('/api/scientific-names', { name: scientific.input.value.trim() });
        await refreshLookups();
        scientificId = created.id;
      } catch (err) {
        return showError('scientific_id', `تعذر إضافة الاسم العلمي: ${err.message}. امسح الحقل لتحفظ المادة بلا اسم علمي.`);
      }
    }
    const supplierId = supplier.id();
    if (supplierId === undefined) return showError('supplier_id', 'المورد غير معرّف. اختره من القائمة أو أضفه بزر +');

    const payload = {
      name: name.value,
      scientific_id: scientificId,
      supplier_id: supplierId,
      category_id: category.value || null,
      shelf_id: shelf.value || null,
      tax_id: tax.value,
      cost_fils: toFils(cost.value),
      sale_fils: toFils(sale.value),
      strips_per_box: strips.value === '' ? '' : Number(strips.value),
      pills_per_strip: pills.value === '' ? '' : Number(pills.value),
      strip_fils: toFils(stripPrice.value),
      pill_fils: toFils(pillPrice.value),
      reorder_level: reorder.value,
      has_expiry: hasExpiry.input.checked,
      is_discountable: discountable.input.checked,
      is_controlled: controlled.input.checked,
      is_service: service.input.checked,
      is_active: active.input.checked,
      commission_pct: commission.value,
      points: points.value,
      offer_fils: toFils(offerPrice.value),
      offer_from: offerFrom.value,
      offer_to: offerTo.value,
      usage_notes: usage.value,
      notes: notes.value,
      barcodes,
    };

    saveBtn.disabled = true;
    try {
      const saved = isNew ? await api.post('/api/items', payload) : await api.put(`/api/items/${item.id}`, payload);
      dirty = false;
      toast(isNew ? `حُفظت المادة بالكود ${saved.code}` : 'حُفظت التعديلات');
      destroy();
      onSaved?.(saved);
    } catch (err) {
      showError(err.field, err.message);
    } finally {
      saveBtn.disabled = false;
    }
  }

  async function remove() {
    const ok = await confirmDialog({
      title: 'حذف المادة', message: `سيُحذف «${item.name}» نهائياً. المادة التي لها حركات لا تُحذف ويمكن إيقافها.`,
      confirmLabel: 'حذف المادة', danger: true,
    });
    if (!ok) return;
    try {
      await api.del(`/api/items/${item.id}`);
      toast('حُذفت المادة');
      destroy();
      onSaved?.(null);
    } catch (err) {
      toast(err.message, 'error');
    }
  }

  async function close() {
    if (dirty) {
      const ok = await confirmDialog({
        title: 'تعديلات غير محفوظة', message: 'ستفقد التعديلات التي لم تُحفظ على هذه المادة.',
        confirmLabel: 'إغلاق بدون حفظ', danger: true,
      });
      if (!ok) return false;
    }
    destroy();
    return true;
  }

  function onKey(e) {
    if (document.querySelector('dialog[open]')) return;
    if (e.key === 'Escape') { e.preventDefault(); close(); }
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') { e.preventDefault(); save(); }
  }
  function destroy() {
    document.removeEventListener('keydown', onKey);
    root().replaceChildren();
    activeDestroy = null;
  }
  activeDestroy?.();
  activeDestroy = destroy;

  document.addEventListener('keydown', onKey);
  setChildren(root(), scrim, drawer);
  syncRetail();
  renderPrice();
  dirty = false;
  name.focus();
}

export function closeItemCard() {
  activeDestroy?.();
}
