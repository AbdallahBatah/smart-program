import { api } from './api.js';
import { h, money, toast, debounce, setChildren } from './ui.js';
import { parseGs1, scanSummary } from './gs1.js';

// حقل بحث عن مادة: يقبل قراءة الباركود (Enter) أو الكتابة بالاسم مع قائمة منسدلة.
// onPick تستلم المادة كاملة (مع تشغيلاتها وبدائلها).
export function itemPicker({ placeholder, onPick, stockFirst = false }) {
  const input = h('input', { type: 'search', placeholder, autocomplete: 'off', 'aria-label': placeholder });
  const list = h('ul', { class: 'picker-list', hidden: true });
  let rows = [];
  let active = 0;
  let requestId = 0;

  function close() {
    list.hidden = true;
    rows = [];
  }

  async function pick(id) {
    close();
    input.value = '';
    try {
      onPick(await api.get(`/api/items/${id}`));
    } catch (err) {
      toast(err.message, 'error');
    }
    input.focus();
  }

  function render() {
    if (!rows.length) {
      setChildren(list, h('li', { class: 'empty-row' }, 'لا مواد مطابقة. تأكد من الكود أو عرّف المادة من شاشة المواد.'));
    } else {
      // انتهاء قريب (خلال 90 يوماً) أو منتهٍ: بالأحمر.
      const soon = new Date(Date.now() + 90 * 86400000).toISOString().slice(0, 10);
      const expiry = (r) => (r.nearest_expiry ? h('span', { class: `num ${r.nearest_expiry <= soon ? 'exp-bad' : 'muted'}` }, `${r.nearest_expiry.slice(8)}-${r.nearest_expiry.slice(5, 7)}-${r.nearest_expiry.slice(0, 4)}`) : h('span', { class: 'muted' }, '—'));
      setChildren(list,
        h('li', { class: 'head' }, h('span', {}, 'المادة'), h('span', {}, 'الرصيد'), h('span', {}, 'سعر الجمهور'), h('span', {}, 'أقرب انتهاء')),
        ...rows.map((r, i) =>
          h('li', { class: i === active ? 'active' : '', onmousedown: (e) => { e.preventDefault(); pick(r.id); } },
            h('span', { class: 'ltr name' }, h('b', {}, r.name), r.code ? h('small', { class: 'num' }, r.code) : null),
            h('span', { class: `num ${r.qty_base > 0 ? '' : 'exp-bad'}` }, r.stock_text || '0'),
            h('b', { class: 'num' }, money(r.sale_fils)),
            expiry(r))));
    }
    list.hidden = false;
  }

  async function search(q) {
    const mine = ++requestId;
    try {
      const result = await api.get(`/api/items?limit=15${stockFirst ? '&stock_first=1' : ''}&q=${encodeURIComponent(q)}`);
      if (mine !== requestId) return null;
      rows = result.rows;
      active = 0;
      return rows;
    } catch (err) {
      toast(err.message, 'error');
      return null;
    }
  }

  input.addEventListener('input', debounce(async () => {
    const q = input.value.trim();
    if (q.length < 2) return close();
    if (await search(q)) render();
  }, 200));

  input.addEventListener('keydown', async (e) => {
    if (e.key === 'ArrowDown' && rows.length) { e.preventDefault(); active = (active + 1) % rows.length; render(); }
    else if (e.key === 'ArrowUp' && rows.length) { e.preventDefault(); active = (active - 1 + rows.length) % rows.length; render(); }
    else if (e.key === 'Escape' && !list.hidden) { e.stopPropagation(); close(); }
    else if (e.key === 'Enter') {
      e.preventDefault();
      const q = input.value.trim();
      if (!q) return;
      if (!list.hidden && rows.length) return pick(rows[active].id);
      // قراءة باركود: مطابقة تامة أولاً، ثم البحث بالاسم.
      requestId++;
      try {
        const item = await api.get(`/api/items/by-code/${encodeURIComponent(q)}`);
        close();
        input.value = '';
        onPick(item);
        return;
      } catch (err) {
        // رمز عبوة (DataMatrix/QR) قُرئ لكن رقم منتجه غير معرَّف لأي مادة: يُعرض ما قُرئ ويُعرض ربطه بمادة.
        const scan = parseGs1(q);
        if (scan) {
          close();
          input.value = '';
          return linkScan(scan);
        }
      }
      const found = await search(q);
      if (found && found.length === 1) pick(found[0].id);
      else if (found) render();
    }
  });
  // نافذة ربط رقم المنتج بمادة: ابحث بالاسم واختر، فيُضاف الباركود لبطاقتها وتُضاف للفاتورة.
  function linkScan(scan) {
    const code = scan.codes[scan.codes.length - 1];
    const q = h('input', { type: 'search', placeholder: 'اكتب اسم المادة لربطها بهذا الرمز', autocomplete: 'off' });
    const out = h('div', { style: 'max-height:40vh;overflow:auto;margin-top:8px' });
    const dialog = h('dialog', { class: 'ask', style: 'width:min(640px,96vw)' },
      h('h3', {}, 'رمز العبوة غير معرَّف لأي مادة'),
      h('p', {}, 'قُرئ من الرمز: ', h('b', { class: 'num' }, `الباركود ${code}`), scanSummary(scan) ? ` · ${scanSummary(scan)}` : ''),
      h('p', { class: 'muted' }, 'اختر المادة مرة واحدة فيُحفظ هذا الباركود في بطاقتها، وبعدها تُقرأ عبواتها مباشرة.'), q, out,
      h('div', { class: 'actions' }, h('button', { class: 'btn', type: 'button', onclick: () => dialog.close() }, 'إلغاء')));
    const run = debounce(async () => {
      if (q.value.trim().length < 2) return setChildren(out);
      try {
        const r = await api.get(`/api/items?limit=15&q=${encodeURIComponent(q.value.trim())}`);
        setChildren(out, r.rows.length ? h('table', { class: 'mini', 'data-plain': '' }, h('tbody', {}, ...r.rows.map((row) => h('tr', { style: 'cursor:pointer', tabIndex: 0, onclick: async () => {
          try {
            const item = await api.post(`/api/items/${row.id}/barcodes`, { barcode: code });
            dialog.close();
            toast(`رُبط الباركود ${code} بالمادة ${item.name}.`);
            onPick({ ...item, scan: { expiry: scan.expiry || null, batch: scan.batch || null, serial: scan.serial || null, produced: scan.produced || null, gtin: scan.gtin } });
          } catch (e2) { toast(e2.message, 'error'); }
        } }, h('td', { class: 'ltr' }, row.name), h('td', { class: 'num' }, row.barcode || row.code || ''), h('td', { class: 'end num' }, `رصيد ${row.stock_text}`), h('td', { class: 'end num' }, money(row.sale_fils)))))) : h('p', { class: 'muted' }, 'لا مواد بهذا الاسم.'));
      } catch (e2) { setChildren(out, h('p', { class: 'ai-error' }, e2.message)); }
    }, 250);
    q.addEventListener('input', run);
    dialog.addEventListener('close', () => { dialog.remove(); input.focus(); });
    document.body.append(dialog);
    dialog.showModal();
    q.focus();
  }
  input.addEventListener('blur', () => setTimeout(close, 120));

  return { el: h('div', { class: 'picker' }, input, list), input, focus: () => input.focus() };
}
