// أدوات المخزون: دمج مادة مكررة في أخرى، وتعديل أسعار البيع بالجملة.
import { api, lookups } from './api.js';
import { h, money, toast, setChildren, confirmDialog } from './ui.js';
import { itemPicker } from './item-picker.js';

// دمج المادة الحالية في مادة أخرى يختارها المستخدم. تعيد true إن تم الدمج.
export function mergeItem(item) {
  return new Promise((resolve) => {
    let done = false;
    const picker = itemPicker({ placeholder: 'امسح باركود المادة الصحيحة أو اكتب اسمها', onPick: async (target) => {
      if (target.id === item.id) return toast('اختر مادة أخرى غير هذه المادة.', 'warning');
      const ok = await confirmDialog({
        title: 'تأكيد الدمج', confirmLabel: 'دمج المادتين', danger: true,
        message: `ستنتقل أرصدة وحركات وباركودات «${item.name}» إلى «${target.name}» ثم تُحذف الأولى. لا يمكن التراجع عن الدمج.`,
      });
      if (!ok) return;
      try {
        await api.post(`/api/items/${item.id}/merge`, { into_id: target.id });
        done = true;
        toast(`دُمجت «${item.name}» في «${target.name}».`);
        dialog.close();
      } catch (err) {
        toast(err.message, 'error');
      }
    } });
    const dialog = h('dialog', { class: 'ask', style: 'width:min(560px,94vw);overflow:visible' },
      h('h3', {}, `دمج «${item.name}» في مادة أخرى`),
      h('p', { class: 'muted' }, 'استخدمه للمادة المعرَّفة مرتين. اختر المادة التي ستبقى.'),
      picker.el,
      h('div', { class: 'actions' }, h('button', { class: 'btn', type: 'button', onclick: () => dialog.close() }, 'إغلاق')));
    dialog.addEventListener('close', () => { dialog.remove(); resolve(done); });
    document.body.append(dialog);
    dialog.showModal();
    picker.focus();
  });
}

// تعديل أسعار البيع بالجملة بنسبة، مع معاينة قبل التنفيذ. تعيد true إن نُفّذ.
export function openBulkPrice() {
  return new Promise((resolve) => {
    let done = false;
    const opt = (rows, all) => [h('option', { value: 0 }, all), ...rows.map((r) => h('option', { value: r.id }, r.name))];
    const supplier = h('select', {}, ...opt(lookups.suppliers, 'كل الموردين'));
    const category = h('select', {}, ...opt(lookups.categories, 'كل التصنيفات'));
    const tax = h('select', {}, ...opt(lookups.taxes.map((t) => ({ id: t.id, name: `ضريبة ${t.rate_pct}%` })), 'كل فئات الضريبة'));
    const pct = h('input', { type: 'text', inputMode: 'decimal', class: 'num ltr', placeholder: 'مثال: 5 أو -3', style: 'width:120px' });
    const out = h('div', { style: 'margin-top:10px' });
    const applyBtn = h('button', { class: 'btn primary', type: 'button', hidden: true }, 'تنفيذ التعديل');
    const body = (apply) => ({ supplier_id: Number(supplier.value), category_id: Number(category.value), tax_id: Number(tax.value), pct: Number(pct.value.replace(',', '.')), apply,
      all: !Number(supplier.value) && !Number(category.value) && !Number(tax.value) });
    const preview = async () => {
      applyBtn.hidden = true;
      try {
        const r = await api.post('/api/items/bulk-price', body(false));
        setChildren(out, h('p', {}, 'سيتغير سعر ', h('b', { class: 'num' }, r.count.toLocaleString('en')), ' مادة. أمثلة:'),
          h('table', { class: 'mini' }, h('tbody', {}, ...r.sample.map((s) => h('tr', {}, h('td', { class: 'ltr' }, s.name), h('td', { class: 'num' }, money(s.old_fils)), h('td', {}, '←'), h('td', { class: 'num' }, h('b', {}, money(s.new_fils))))))));
        applyBtn.hidden = !r.count;
      } catch (err) {
        setChildren(out, h('p', { class: 'ai-error' }, err.message));
      }
    };
    applyBtn.onclick = async () => {
      const ok = await confirmDialog({ title: 'تعديل الأسعار بالجملة', message: 'ستتغير أسعار البيع للمواد المعروضة وتشغيلاتها. يُسجَّل التعديل في سجل التعديلات.', confirmLabel: 'تنفيذ', danger: true });
      if (!ok) return;
      try {
        const r = await api.post('/api/items/bulk-price', body(true));
        done = true;
        toast(`عُدّل سعر ${r.count.toLocaleString('en')} مادة.`);
        dialog.close();
      } catch (err) {
        toast(err.message, 'error');
      }
    };
    const dialog = h('dialog', { class: 'ask', style: 'width:min(620px,95vw)' },
      h('h3', {}, 'تعديل أسعار البيع بالجملة'),
      h('p', { class: 'muted' }, 'اختر المواد ثم النسبة: الموجبة ترفع السعر والسالبة تخفضه. السعر الجديد يُقرَّب حسب إعداد التقريب.'),
      h('div', { class: 'rep-filters' }, supplier, category, tax, pct, h('button', { class: 'btn', type: 'button', onclick: preview }, 'عرض المعاينة')),
      out,
      h('div', { class: 'actions' }, applyBtn, h('button', { class: 'btn', type: 'button', onclick: () => dialog.close() }, 'إغلاق')));
    dialog.addEventListener('close', () => { dialog.remove(); resolve(done); });
    document.body.append(dialog);
    dialog.showModal();
  });
}
