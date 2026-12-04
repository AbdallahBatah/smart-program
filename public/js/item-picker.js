import { api } from './api.js';
import { h, money, toast, debounce, setChildren } from './ui.js';

// حقل بحث عن مادة: يقبل قراءة الباركود (Enter) أو الكتابة بالاسم مع قائمة منسدلة.
// onPick تستلم المادة كاملة (مع تشغيلاتها وبدائلها).
export function itemPicker({ placeholder, onPick }) {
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
      setChildren(list, ...rows.map((r, i) =>
        h('li', { class: i === active ? 'active' : '', onmousedown: (e) => { e.preventDefault(); pick(r.id); } },
          h('span', { class: 'grow ltr' }, r.name),
          h('span', { class: 'muted num' }, `رصيد ${r.stock_text}`),
          h('b', { class: 'num' }, money(r.sale_fils)))));
    }
    list.hidden = false;
  }

  async function search(q) {
    const mine = ++requestId;
    try {
      const result = await api.get(`/api/items?limit=10&q=${encodeURIComponent(q)}`);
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
      } catch {
        /* ليس كوداً مطابقاً */
      }
      const found = await search(q);
      if (found && found.length === 1) pick(found[0].id);
      else if (found) render();
    }
  });
  input.addEventListener('blur', () => setTimeout(close, 120));

  return { el: h('div', { class: 'picker' }, input, list), input, focus: () => input.focus() };
}
