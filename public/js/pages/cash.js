// الصندوق: سندات القبض والصرف، حركة الدرج النقدي منذ آخر إغلاق، وإغلاق الوردية.
import { api, lookups } from '../api.js';
import { h, money, formatDate, toast, setChildren, confirmDialog, crudToolbar } from '../ui.js';

const toFils = (text) => Math.round(Number(String(text).replace(',', '.')) * 1000);
const fromFils = (f) => (f / 1000).toFixed(3);
const localTime = (utc) => (utc ? new Date(`${utc.replace(' ', 'T')}Z`).toLocaleString('en-GB', { day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' }) : '');

export async function cashPage(view) {
  if (window.__DEMO__) {
    view.append(h('div', { class: 'page-head' }, h('h1', {}, 'الصندوق')),
      h('div', { class: 'card' }, h('h3', {}, 'هذه الشاشة في البرنامج الفعلي'),
        h('p', {}, 'سندات القبض والصرف، المصاريف بتصنيفاتها، حركة الدرج النقدي، وإغلاق الوردية تعمل في البرنامج الفعلي على Replit.')));
    return;
  }
  const meta = await api.get('/api/cash/meta');
  const today = new Date().toISOString().slice(0, 10);
  let editing = null;
  let type = 'payment';

  // ---------- النموذج ----------
  const typeSeg = h('div', { class: 'seg' });
  const kind = h('select', {});
  const amount = h('input', { type: 'text', inputMode: 'decimal', class: 'num ltr', placeholder: '0.000' });
  const method = h('select', {}, ...Object.entries(meta.methods).map(([v, t]) => h('option', { value: v }, t)));
  const category = h('select', {}, h('option', { value: 0 }, 'اختر التصنيف'), ...meta.categories.map((c) => h('option', { value: c.id }, c.name)));
  const supplier = h('select', {}, h('option', { value: 0 }, 'اختر المورد'), ...lookups.suppliers.map((s) => h('option', { value: s.id }, s.name)));
  const party = h('input', { type: 'text', placeholder: 'اسم العميل أو الجهة' });
  const docDate = h('input', { type: 'date', value: today });
  const notes = h('input', { type: 'text', placeholder: 'البيان' });
  const fCategory = h('div', { class: 'field w3', 'data-field': 'category_id' }, h('label', {}, 'تصنيف المصروف'), category);
  const fSupplier = h('div', { class: 'field w3', 'data-field': 'supplier_id' }, h('label', {}, 'المورد'), supplier);
  const fParty = h('div', { class: 'field w3', 'data-field': 'party_name' }, h('label', {}, 'الاسم'), party);
  const note = h('span', { class: 'editing-note', hidden: true });

  function drawType() {
    setChildren(typeSeg, ...[['payment', 'سند صرف'], ['receipt', 'سند قبض']].map(([v, t]) =>
      h('button', { type: 'button', class: v === type ? 'active' : '', 'aria-pressed': v === type, disabled: !!editing, onclick: () => { type = v; drawType(); } }, t)));
    const current = kind.value;
    setChildren(kind, ...Object.entries(meta.kinds[type]).map(([v, t]) => h('option', { value: v, selected: v === current }, t)));
    drawKind();
  }
  function drawKind() {
    fCategory.hidden = kind.value !== 'expense';
    fSupplier.hidden = kind.value !== 'supplier';
    fParty.hidden = kind.value === 'expense' || kind.value === 'supplier';
  }
  kind.onchange = drawKind;
  function reset() {
    editing = null;
    amount.value = '';
    notes.value = '';
    party.value = '';
    category.value = 0;
    supplier.value = 0;
    method.value = 'cash';
    docDate.value = today;
    note.hidden = true;
    crud.set('delete', { disabled: true, title: 'افتح سنداً محفوظاً من القائمة لحذفه' });
    drawType();
    amount.focus();
  }
  function load(v) {
    editing = v;
    type = v.type;
    drawType();
    kind.value = v.kind;
    drawKind();
    amount.value = fromFils(v.amount_fils);
    method.value = v.method;
    category.value = v.category_id || 0;
    supplier.value = v.supplier_id || 0;
    party.value = v.party_name || '';
    docDate.value = v.doc_date;
    notes.value = v.notes || '';
    note.hidden = false;
    note.textContent = `تعديل ${v.type_label} ${v.number}`;
    crud.set('delete', { disabled: false, title: `حذف ${v.number}` });
    amount.focus();
  }
  async function save() {
    const body = { type, kind: kind.value, amount_fils: toFils(amount.value), method: method.value, category_id: Number(category.value), supplier_id: Number(supplier.value),
      party_name: party.value, doc_date: docDate.value, notes: notes.value };
    try {
      const v = editing ? await api.put(`/api/cash/vouchers/${editing.id}`, body) : await api.post('/api/cash/vouchers', body);
      toast(`${editing ? 'عُدّل' : 'حُفظ'} ${v.type_label} ${v.number} بمبلغ ${money(v.amount_fils)}`);
      reset();
      refresh();
    } catch (err) {
      toast(err.message, 'error');
      view.querySelector(`[data-field="${err.field}"] input, [data-field="${err.field}"] select`)?.focus();
    }
  }
  async function remove() {
    if (!editing) return;
    if (!(await confirmDialog({ title: `حذف ${editing.type_label} ${editing.number}`, message: 'سيُلغى السند ويخرج من حساب الصندوق.', confirmLabel: 'حذف السند', danger: true }))) return;
    try {
      await api.del(`/api/cash/vouchers/${editing.id}`);
      reset();
      refresh();
    } catch (err) {
      toast(err.message, 'error');
    }
  }
  const crud = crudToolbar({
    new: { title: 'سند جديد', run: reset }, edit: { disabled: true, title: 'اضغط على سند في القائمة لتعديله' },
    delete: { disabled: true, run: remove }, save: { key: 'Ctrl+S', run: save }, cancel: { title: 'تفريغ النموذج', run: reset },
  });

  // ---------- الدرج وإغلاق الوردية ----------
  const drawerBox = h('div', {});
  const listBox = h('div', {});
  const closesBox = h('div', {});
  const line = (label, value, cls = '') => h('div', { class: `p-row ${cls}` }, h('span', {}, label), h('span', { class: 'num' }, value));
  function closeShift(d) {
    const counted = h('input', { type: 'text', inputMode: 'decimal', class: 'num ltr', placeholder: '0.000' });
    const kept = h('input', { type: 'text', inputMode: 'decimal', class: 'num ltr', value: fromFils(meta.float_fils) });
    const user = h('input', { type: 'text', placeholder: 'اسم الصيدلاني' });
    const n = h('input', { type: 'text', placeholder: 'ملاحظة عن الفرق إن وجد' });
    const diff = h('b', { class: 'num' }, '—');
    let keptTouched = false;
    kept.oninput = () => { keptTouched = true; };
    counted.oninput = () => {
      // المتروك للوردية التالية لا يتجاوز المعدود.
      if (!keptTouched && Number.isFinite(toFils(counted.value))) kept.value = fromFils(Math.min(meta.float_fils, Math.max(0, toFils(counted.value))));
      const v = toFils(counted.value) - d.expected_fils;
      diff.textContent = Number.isFinite(v) ? `${v > 0 ? '+' : ''}${money(v)}` : '—';
      diff.className = `num ${v < 0 ? 'neg' : v > 0 ? 'pos' : ''}`;
    };
    const dialog = h('dialog', { class: 'ask', style: 'width:min(460px,94vw)' },
      h('h3', {}, 'إغلاق الوردية'),
      h('p', {}, 'المتوقع في الدرج: ', h('b', { class: 'num' }, money(d.expected_fils))),
      h('div', { class: 'fields' },
        h('div', { class: 'field w6' }, h('label', {}, 'المعدود في الدرج'), counted),
        h('div', { class: 'field w6' }, h('label', {}, 'يبقى للوردية التالية'), kept),
        h('div', { class: 'field w6' }, h('label', {}, 'المستخدم'), user),
        h('div', { class: 'field w6' }, h('label', {}, 'ملاحظات'), n)),
      h('p', {}, 'الفرق: ', diff),
      h('div', { class: 'actions' },
        h('button', { class: 'btn primary', type: 'button', onclick: async () => {
          try {
            const c = await api.post('/api/cash/close', { counted_fils: toFils(counted.value), kept_fils: toFils(kept.value), user_name: user.value, notes: n.value });
            dialog.close();
            toast(c.diff_fils ? `أُغلقت الوردية بفرق ${money(c.diff_fils)}` : 'أُغلقت الوردية والصندوق مطابق.', c.diff_fils ? 'warning' : 'success');
            refresh();
          } catch (err) {
            toast(err.message, 'error');
          }
        } }, 'حفظ الإغلاق'),
        h('button', { class: 'btn', type: 'button', onclick: () => dialog.close() }, 'إلغاء')));
    dialog.addEventListener('close', () => dialog.remove());
    document.body.append(dialog);
    dialog.showModal();
    counted.focus();
  }

  async function refresh() {
    try {
      const [d, list] = await Promise.all([api.get('/api/cash/drawer'), api.get('/api/cash/vouchers')]);
      const other = d.by_method.filter((m) => m.method !== 'cash');
      const METHOD = { card: 'بطاقة', cliq: 'CLIQ', wallet: 'محفظة', credit: 'ذمم' };
      setChildren(drawerBox,
        h('h3', {}, 'الدرج النقدي'),
        h('p', { class: 'muted' }, d.since ? `منذ آخر إغلاق: ${localTime(d.since)}` : 'لم تُغلق أي وردية بعد.'),
        line('الرصيد الافتتاحي', money(d.float_fils)), line(`مبيعات نقدية (${d.sales_count} فاتورة)`, `+${money(d.cash_sales_fils)}`),
        line('مرتجعات بيع نقدية', `-${money(d.cash_returns_fils)}`), line('مشتريات نقدية', `-${money(d.cash_purchases_fils)}`),
        line('سندات قبض نقدية', `+${money(d.receipts_fils)}`), line('سندات صرف نقدية', `-${money(d.payments_fils)}`),
        line('المتوقع في الدرج', money(d.expected_fils), 'strong'),
        other.length ? h('p', { class: 'muted', style: 'margin:8px 0 0' }, 'غير النقدي: ', other.map((m) => `${METHOD[m.method] || m.method} ${money(m.amount_fils)}`).join('، ')) : null,
        h('button', { class: 'btn primary', type: 'button', style: 'margin-top:12px', onclick: () => closeShift(d) }, 'إغلاق الوردية'));
      setChildren(listBox,
        h('p', { class: 'muted' }, `سندات هذا الشهر: قبض ${money(list.receipts_fils)}، صرف ${money(list.payments_fils)}. اضغط على السند لتعديله.`),
        list.rows.length ? h('div', { class: 'table-wrap' }, h('table', { class: 'grid' },
          h('thead', {}, h('tr', {}, h('th', {}, 'السند'), h('th', {}, 'التاريخ'), h('th', {}, 'النوع'), h('th', {}, 'البيان'), h('th', {}, 'الطريقة'), h('th', { class: 'num' }, 'المبلغ'))),
          h('tbody', {}, ...list.rows.map((v) => h('tr', { tabIndex: 0, style: 'cursor:pointer', onclick: () => load(v), onkeydown: (e) => { if (e.key === 'Enter') load(v); } },
            h('td', { class: 'num' }, v.number), h('td', { class: 'num' }, formatDate(v.doc_date)),
            h('td', {}, h('span', { class: `tag ${v.type === 'receipt' ? 'ok' : 'warn'}` }, v.kind_label)),
            h('td', {}, [v.category_name || v.supplier_name || v.party_name, v.notes].filter(Boolean).join(' · ')), h('td', {}, v.method_label),
            h('td', { class: `num ${v.type === 'receipt' ? 'pos' : 'neg'}` }, `${v.type === 'receipt' ? '+' : '-'}${money(v.amount_fils)}`))))))
          : h('div', { class: 'card' }, 'لا سندات هذا الشهر. سجّل أول سند من النموذج أعلاه.'));
      setChildren(closesBox, d.closes.length ? h('div', { class: 'table-wrap' }, h('table', { class: 'grid' },
        h('thead', {}, h('tr', {}, h('th', {}, 'وقت الإغلاق'), h('th', {}, 'المستخدم'), h('th', { class: 'num' }, 'المتوقع'), h('th', { class: 'num' }, 'المعدود'), h('th', { class: 'num' }, 'الفرق'), h('th', {}, 'ملاحظات'))),
        h('tbody', {}, ...d.closes.map((c) => h('tr', {}, h('td', { class: 'num' }, localTime(c.closed_at)), h('td', {}, c.user_name || ''), h('td', { class: 'num' }, money(c.expected_fils)),
          h('td', { class: 'num' }, money(c.counted_fils)), h('td', { class: `num ${c.diff_fils < 0 ? 'neg' : c.diff_fils > 0 ? 'pos' : ''}` }, money(c.diff_fils)), h('td', {}, c.notes || '')))))) : h('p', { class: 'muted' }, 'لا إغلاقات بعد.'));
    } catch (err) {
      setChildren(drawerBox, h('p', { class: 'ai-error' }, err.message));
    }
  }

  view.append(
    h('div', { class: 'page-head' }, h('h1', {}, 'الصندوق')),
    h('div', { class: 'crud-bar' }, crud.el, note),
    h('div', { class: 'cash-grid' },
      h('section', { class: 'card' }, h('div', { style: 'display:flex;gap:12px;align-items:center;margin-bottom:12px' }, h('h3', {}, 'سند جديد'), typeSeg),
        h('div', { class: 'fields' },
          h('div', { class: 'field w3' }, h('label', {}, 'النوع'), kind),
          h('div', { class: 'field w3', 'data-field': 'amount' }, h('label', {}, 'المبلغ (دينار)'), amount),
          h('div', { class: 'field w3' }, h('label', {}, 'طريقة الدفع'), method),
          h('div', { class: 'field w3' }, h('label', {}, 'التاريخ'), docDate),
          fCategory, fSupplier, fParty,
          h('div', { class: 'field w6' }, h('label', {}, 'البيان'), notes))),
      h('section', { class: 'card paper-like' }, drawerBox)),
    h('h3', { style: 'margin:6px 0 8px' }, 'السندات'), listBox,
    h('h3', { style: 'margin:18px 0 8px' }, 'إغلاقات الوردية'), closesBox);
  const onKey = (e) => { if ((e.ctrlKey || e.metaKey) && e.key === 's') { e.preventDefault(); save(); } };
  document.addEventListener('keydown', onKey);
  reset();
  refresh();
  return () => document.removeEventListener('keydown', onKey);
}
