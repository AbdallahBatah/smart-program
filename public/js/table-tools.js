// ترتيب وفلترة لكل الجداول في البرنامج: الضغط على عنوان العمود يرتّب، وخانة فوق الجدول تفلتر سطوره.
// لا تُمسّ جداول الإدخال (التي في سطورها حقول) حتى لا يختلط ترتيب بياناتها.
const SKIP = (table) => table.classList.contains('lines') || table.dataset.plain !== undefined || table.closest('#print-root') || !table.tHead || !table.tBodies[0]
  || table.tBodies[0].querySelector('input, select, textarea');

function value(cell) {
  const text = (cell?.textContent || '').trim();
  const date = /^(\d{1,2})[\/-](\d{1,2})[\/-](\d{4})/.exec(text);
  if (date) return { n: Number(`${date[3]}${date[2].padStart(2, '0')}${date[1].padStart(2, '0')}`), t: text };
  const num = text.replace(/[,٬\s%]/g, '');
  if (num !== '' && /^-?\d+(\.\d+)?$/.test(num)) return { n: Number(num), t: text };
  return { n: null, t: text };
}

function sortBy(table, th) {
  const index = [...th.parentNode.children].indexOf(th);
  const dir = th.getAttribute('aria-sort') === 'ascending' ? 'descending' : 'ascending';
  for (const other of table.tHead.querySelectorAll('th')) other.removeAttribute('aria-sort');
  th.setAttribute('aria-sort', dir);
  const body = table.tBodies[0];
  const rows = [...body.rows];
  const keyed = rows.map((row) => ({ row, v: value(row.cells[index]) }));
  const numeric = keyed.filter((k) => k.v.t !== '' && k.v.t !== '—').every((k) => k.v.n !== null);
  keyed.sort((a, b) => {
    const r = numeric ? (a.v.n ?? -Infinity) - (b.v.n ?? -Infinity) : a.v.t.localeCompare(b.v.t, 'ar', { numeric: true });
    return dir === 'ascending' ? r : -r;
  });
  body.append(...keyed.map((k) => k.row));
}

function addFilter(table) {
  if (table.dataset.tools) return;
  table.dataset.tools = '1';
  if (table.tBodies[0].rows.length < 8 || table.closest('dialog.pick, .picker-list')) return;
  const input = document.createElement('input');
  input.type = 'search';
  input.className = 'table-filter';
  input.placeholder = 'فلترة الجدول: اكتب أي جزء من أي عمود';
  input.setAttribute('aria-label', 'فلترة سطور الجدول');
  const count = document.createElement('span');
  count.className = 'table-filter-count muted num';
  const bar = document.createElement('div');
  bar.className = 'table-tools';
  bar.append(input, count);
  input.addEventListener('input', () => {
    const words = input.value.trim().toLowerCase().split(/\s+/).filter(Boolean);
    let shown = 0;
    for (const row of table.tBodies[0].rows) {
      const text = row.textContent.toLowerCase();
      const ok = words.every((w) => text.includes(w));
      row.hidden = !ok;
      if (ok) shown++;
    }
    count.textContent = words.length ? `${shown.toLocaleString('en')} من ${table.tBodies[0].rows.length.toLocaleString('en')}` : '';
  });
  (table.closest('.table-wrap') || table).before(bar);
}

export function enableTableTools() {
  document.addEventListener('click', (e) => {
    const th = e.target.closest?.('thead th');
    if (!th || e.target.closest('input, select, button, a')) return;
    const table = th.closest('table');
    if (!table || SKIP(table)) return;
    sortBy(table, th);
  });
  // كل جدول قابل للترتيب يُعلَّم ليظهر سهمان بجانب عنوان كل عمود.
  const scan = () => { for (const table of document.querySelectorAll('table:not([data-tools])')) if (!SKIP(table)) { table.dataset.sortable = '1'; addFilter(table); } };
  let timer = null;
  new MutationObserver(() => { clearTimeout(timer); timer = setTimeout(scan, 120); }).observe(document.body, { childList: true, subtree: true });
  scan();
}
