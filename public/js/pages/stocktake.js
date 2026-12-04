// الجرد: امسح المواد أو اسحب عينة عشوائية، اكتب المعدود، والبرنامج يضبط الرصيد ويسجل الفروقات في سند جرد.
import { api } from '../api.js';
import { h, money, formatDate, toast, setChildren, confirmDialog, crudToolbar } from '../ui.js';
import { itemPicker } from '../item-picker.js';
import { openDocument, documentList } from './documents.js';

export async function stocktakePage(view) {
  let rows = [];
  let random = false;
  const tbody = h('tbody', {});
  const summary = h('div', { class: 'stk-summary' });
  const notes = h('input', { type: 'text', placeholder: 'ملاحظة (اختياري): مثل رف المسكنات' });
  const picker = itemPicker({ placeholder: 'امسح الباركود أو اكتب اسم المادة لإضافتها إلى الجرد', onPick: (item) => addItem(item.id) });

  const toBase = (r) => {
    const v = Number(String(r.counted).replace(',', '.'));
    if (r.counted === '' || !Number.isFinite(v) || v < 0) return null;
    const boxes = Math.floor(v + 1e-9);
    return boxes * r.per_box + Math.round((v - boxes) * 1000);
  };
  async function addItem(itemId) {
    try {
      const lots = await api.get(`/api/stocktake/lots?item_id=${itemId}`);
      if (!lots.length) return toast('هذه المادة بلا تشغيلات. أدخلها بسند إدخال أولاً.', 'warning');
      for (const l of lots) if (!rows.some((r) => r.lot_id === l.lot_id)) rows.push({ ...l, counted: '' });
      draw();
      tbody.querySelector(`[data-lot="${lots[0].lot_id}"] input`)?.focus();
    } catch (err) {
      toast(err.message, 'error');
    }
  }
  async function loadRandom() {
    if (rows.length && !(await confirmDialog({ title: 'جرد عشوائي جديد', message: 'ستُستبدل القائمة الحالية بعينة عشوائية.', confirmLabel: 'سحب عينة' }))) return;
    try {
      rows = (await api.get('/api/stocktake/random?n=20')).map((l) => ({ ...l, counted: '' }));
      random = true;
      draw();
      toast(`سُحبت ${rows.length} تشغيلة عشوائياً. عدّها واكتب المعدود.`, 'info');
    } catch (err) {
      toast(err.message, 'error');
    }
  }
  function drawSummary() {
    const done = rows.filter((r) => toBase(r) !== null);
    const diffs = done.filter((r) => toBase(r) !== r.qty_base);
    const value = diffs.reduce((s, r) => s + Math.round(((toBase(r) - r.qty_base) / r.per_box) * r.cost_fils), 0);
    setChildren(summary,
      h('span', {}, 'السطور: ', h('b', { class: 'num' }, rows.length)), h('span', {}, 'عُدّ منها: ', h('b', { class: 'num' }, done.length)),
      h('span', {}, 'فيها فرق: ', h('b', { class: 'num' }, diffs.length)), h('span', {}, 'قيمة الفروقات بالكلفة: ', h('b', { class: `num ${value < 0 ? 'neg' : ''}` }, money(value))));
  }
  function draw() {
    setChildren(tbody, ...(rows.length ? rows.map((r) => {
      const diffCell = h('td', { class: 'num' });
      const showDiff = () => {
        const b = toBase(r);
        const d = b === null ? null : b - r.qty_base;
        diffCell.textContent = d === null ? '' : d === 0 ? 'مطابق' : `${d > 0 ? '+' : ''}${Math.round((d / r.per_box) * 1000) / 1000}`;
        diffCell.className = `num ${d ? (d < 0 ? 'neg' : 'pos') : 'muted'}`;
      };
      const input = h('input', { type: 'text', inputMode: 'decimal', class: 'num ltr w-qty', value: r.counted, placeholder: '—', 'aria-label': 'المعدود',
        oninput: (e) => { r.counted = e.target.value.trim(); showDiff(); drawSummary(); },
        onkeydown: (e) => { if (e.key === 'Enter') { e.preventDefault(); (e.target.closest('tr').nextElementSibling?.querySelector('input') || picker.input)?.focus(); } } });
      showDiff();
      return h('tr', { 'data-lot': r.lot_id },
        h('td', { class: 'ltr' }, r.name), h('td', {}, r.shelf || ''), h('td', { class: 'num' }, formatDate(r.expiry)), h('td', { class: 'num' }, r.qty_text),
        h('td', {}, input), diffCell,
        h('td', {}, h('button', { class: 'btn small ghost', type: 'button', title: 'إزالة السطر من الجرد', onclick: () => { rows = rows.filter((x) => x !== r); draw(); } }, '×')));
    }) : [h('tr', {}, h('td', { colSpan: 7, class: 'muted', style: 'text-align:center;padding:26px' }, 'امسح أول مادة، أو اضغط «جرد عشوائي» لسحب عينة.'))]));
    drawSummary();
  }
  async function save() {
    const lines = rows.filter((r) => toBase(r) !== null).map((r) => ({ lot_id: r.lot_id, counted: r.counted }));
    if (!lines.length) return toast('اكتب الكمية المعدودة لسطر واحد على الأقل.', 'warning');
    const skipped = rows.length - lines.length;
    if (skipped && !(await confirmDialog({ title: 'سطور بلا عدّ', message: `${skipped} سطراً بلا كمية معدودة ولن تدخل في الجرد.`, confirmLabel: 'حفظ المعدود فقط' }))) return;
    try {
      const doc = await api.post('/api/stocktake', { lines, notes: notes.value, random });
      rows = [];
      random = false;
      notes.value = '';
      draw();
      history.reload?.();
      toast(`حُفظ سند الجرد ${doc.number}`);
      openDocument(doc.id, { saved: { title: `حُفظ سند الجرد ${doc.number}`, text: 'ضُبطت الأرصدة على المعدود وسُجلت الفروقات.' } });
    } catch (err) {
      toast(err.message, 'error');
    }
  }
  const clear = async () => {
    if (rows.length && !(await confirmDialog({ title: 'إلغاء الجرد', message: 'ستُحذف القائمة ولن يتغير أي رصيد.', confirmLabel: 'إلغاء الجرد', danger: true }))) return;
    rows = [];
    random = false;
    draw();
  };
  const history = {};
  const historyBox = h('div', {});
  view.append(
    h('div', { class: 'page-head' }, h('h1', {}, 'الجرد'), h('div', { class: 'spacer' }),
      h('button', { class: 'btn', type: 'button', title: 'يسحب 20 تشغيلة عشوائياً للتحقق السريع من دقة المخزون', onclick: loadRandom }, 'جرد عشوائي')),
    h('div', { class: 'crud-bar' }, crudToolbar({
      new: { title: 'جرد جديد', run: clear }, edit: { disabled: true, title: 'سند الجرد لا يُعدَّل: أعد جرد المادة لتصحيحه' },
      delete: { title: 'حذف قائمة الجرد الحالية', run: clear }, save: { key: 'Ctrl+S', run: save }, cancel: { title: 'إلغاء الجرد الحالي', run: clear },
    }).el),
    h('div', { class: 'card' }, picker.el, h('div', { style: 'margin-top:8px' }, notes),
      h('p', { class: 'muted', style: 'margin:8px 0 0' }, 'المعدود بالصيغة نفسها: 2.003 تعني علبتين و3 وحدات تجزئة. اترك السطر فارغاً إن لم تعدّه.')),
    h('div', { class: 'table-wrap' }, h('table', { class: 'grid' },
      h('thead', {}, h('tr', {}, h('th', {}, 'المادة'), h('th', {}, 'الرف'), h('th', {}, 'الانتهاء'), h('th', {}, 'رصيد البرنامج'), h('th', {}, 'المعدود'), h('th', {}, 'الفرق'), h('th', {}, ''))), tbody)),
    summary, h('h3', { style: 'margin:18px 0 8px' }, 'سندات الجرد السابقة'), historyBox);
  const onKey = (e) => { if ((e.ctrlKey || e.metaKey) && e.key === 's') { e.preventDefault(); save(); } };
  document.addEventListener('keydown', onKey);
  draw();
  try { history.reload = documentList(historyBox, { types: [['stocktake', 'سند جرد']] }); } catch { /* القائمة اختيارية */ }
  return () => document.removeEventListener('keydown', onKey);
}
