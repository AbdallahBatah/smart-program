// العمولات: بطاقة المدير في المساعد (عمولة كل مستخدم) ونافذة إعداد القواعد.
import { api } from './api.js';
import { h, money, formatDate, toast, setChildren } from './ui.js';
import { itemPicker } from './item-picker.js';

const KIND = { near: 'قريب الانتهاء', item: 'عمولة المادة', supplier: 'مورد', account: 'حساب' };
const pctInput = (value, label) => h('input', { type: 'text', inputMode: 'decimal', class: 'num ltr', style: 'width:80px', value: value ?? '', placeholder: '0', 'aria-label': label });

// بطاقة «عمولة كل مستخدم» للفترة. period = { from, to } أو null للشهر الحالي.
export function commissionCard(period, { onChange } = {}) {
  const card = h('section', { class: 'card', hidden: true });
  const q = period ? `?from=${period.from}&to=${period.to}` : '';
  api.get(`/api/commission/report${q}`).then((r) => {
    card.hidden = false;
    setChildren(card,
      h('div', { style: 'display:flex;gap:10px;align-items:center;flex-wrap:wrap' },
        h('h3', { style: 'margin:0' }, `عمولة كل مستخدم: ${formatDate(r.from)} - ${formatDate(r.to)}`),
        h('span', { class: 'tag info' }, `المجموع ${money(r.total_fils)}`),
        h('span', { style: 'flex:1' }),
        h('button', { class: 'btn small', type: 'button', onclick: () => openCommissionSettings(onChange) }, 'إعداد العمولات')),
      r.users.length
        ? h('table', { class: 'mini', style: 'margin-top:10px', 'data-sortable': '' },
          h('thead', {}, h('tr', {}, h('th', {}, 'المستخدم'), h('th', {}, 'سطور البيع'), h('th', {}, 'قيمة المبيعات'), h('th', {}, 'قريب الانتهاء'), h('th', {}, 'عمولة مواد'), h('th', {}, 'مورد / حساب'), h('th', {}, 'العمولة'), h('th', {}, 'النسبة الفعلية'))),
          h('tbody', {}, ...r.users.map((u) => h('tr', {},
            h('td', {}, h('b', {}, u.user_name)), h('td', { class: 'num' }, u.lines.toLocaleString('en')), h('td', { class: 'num' }, money(u.base_fils)),
            h('td', { class: 'num' }, money(u.near_fils)), h('td', { class: 'num' }, money(u.item_fils)), h('td', { class: 'num' }, money(u.supplier_fils + u.account_fils)),
            h('td', { class: 'num' }, h('b', {}, money(u.commission_fils))),
            h('td', { class: 'num' }, u.base_fils ? `${((u.commission_fils * 100) / u.base_fils).toFixed(2)}%` : '')))))
        : h('p', { class: 'muted', style: 'margin-top:8px' }, 'لا عمولات في هذه الفترة. حدّد نسبة قريب الانتهاء أو أضف عمولة على مواد من «إعداد العمولات».'),
      r.rows.length ? h('details', { style: 'margin-top:8px' }, h('summary', {}, `تفصيل آخر ${r.rows.length} سطر عليه عمولة`),
        h('table', { class: 'mini' },
          h('thead', {}, h('tr', {}, h('th', {}, 'التاريخ'), h('th', {}, 'الفاتورة'), h('th', {}, 'المستخدم'), h('th', {}, 'المادة'), h('th', {}, 'القيمة'), h('th', {}, 'السبب'), h('th', {}, '%'), h('th', {}, 'العمولة'))),
          h('tbody', {}, ...r.rows.map((x) => h('tr', {},
            h('td', { class: 'num' }, formatDate(x.doc_date)), h('td', { class: 'num' }, x.number), h('td', {}, x.user_name || ''), h('td', { class: 'ltr' }, x.item_name),
            h('td', { class: 'num' }, money(x.total_fils)), h('td', {}, `${KIND[x.kind]}${x.note ? ` · ${x.note}` : ''}`), h('td', { class: 'num' }, x.pct), h('td', { class: 'num' }, money(x.commission_fils))))))) : null);
  }).catch(() => {});
  return card;
}

export async function openCommissionSettings(onChange) {
  let data;
  try { data = await api.get('/api/commission/rules'); } catch (err) { return toast(err.message, 'error'); }
  const near = data.rules.find((r) => r.kind === 'near') || { days: 90, pct: 0 };
  const days = h('input', { type: 'text', inputMode: 'numeric', class: 'num ltr', style: 'width:80px', value: near.days, 'aria-label': 'أيام قرب الانتهاء' });
  const nearPct = pctInput(near.pct || '', 'نسبة عمولة قريب الانتهاء');
  let extra = data.rules.filter((r) => r.kind !== 'near').map((r) => ({ ...r }));
  let items = data.items;
  const extraBox = h('div', {});
  const itemsBox = h('div', {});
  const changed = { any: false };

  const drawExtra = () => setChildren(extraBox, extra.length
    ? h('table', { class: 'mini' }, h('tbody', {}, ...extra.map((r) => h('tr', {},
      h('td', {}, h('span', { class: 'tag' }, r.kind === 'supplier' ? 'مورد' : 'حساب زبون')), h('td', {}, r.name), h('td', { class: 'num' }, `${r.pct}%`),
      h('td', {}, h('button', { class: 'btn small danger', type: 'button', onclick: () => { extra = extra.filter((x) => x !== r); drawExtra(); } }, 'إلغاء'))))))
    : h('p', { class: 'muted' }, 'لا عمولة على حسابات.'));
  const drawItems = () => setChildren(itemsBox, items.length
    ? h('div', { style: 'max-height:220px;overflow:auto' }, h('table', { class: 'mini' }, h('tbody', {}, ...items.map((it) => {
      const p = pctInput(it.commission_pct, `عمولة ${it.name}`);
      const save = async (value) => {
        try { await api.put(`/api/commission/items/${it.id}`, { pct: value }); changed.any = true; if (!value) { items = items.filter((x) => x !== it); drawItems(); } else { it.commission_pct = value; toast(`عمولة ${it.name}: ${value}%`); } } catch (err) { toast(err.message, 'error'); }
      };
      p.addEventListener('change', () => { const v = Number(p.value); if (Number.isFinite(v) && v >= 0 && v <= 100) save(v); else p.classList.add('invalid'); });
      return h('tr', {}, h('td', { class: 'ltr' }, it.name), h('td', { style: 'white-space:nowrap' }, p, ' %'), h('td', {}, h('button', { class: 'btn small danger', type: 'button', onclick: () => save(0) }, 'إلغاء')));
    }))))
    : h('p', { class: 'muted' }, 'لا مواد عليها عمولة.'));

  // إضافة عمولة مادة
  const newItemPct = pctInput('', 'نسبة عمولة المادة الجديدة');
  const picker = itemPicker({ placeholder: 'ابحث عن مادة لإضافة عمولة عليها', onPick: async (item) => {
    const v = Number(newItemPct.value);
    if (!(v > 0 && v <= 100)) { newItemPct.focus(); return toast('اكتب نسبة العمولة أولاً ثم اختر المادة.', 'error'); }
    try {
      const saved = await api.put(`/api/commission/items/${item.id}`, { pct: v });
      changed.any = true;
      items = [{ id: saved.id, name: saved.name, commission_pct: v }, ...items.filter((x) => x.id !== saved.id)];
      drawItems(); toast(`أُضيفت عمولة ${v}% على ${saved.name}`);
    } catch (err) { toast(err.message, 'error'); }
  } });

  // إضافة عمولة حساب
  const kind = h('select', { 'aria-label': 'نوع الحساب' }, h('option', { value: 'supplier' }, 'مورد (كل مواده)'), h('option', { value: 'account' }, 'حساب زبون / شركة'));
  const supplier = h('select', { 'aria-label': 'المورد' }, h('option', { value: '' }, 'اختر المورد'), ...data.suppliers.map((s) => h('option', { value: s.id }, s.name)));
  const account = h('input', { type: 'text', placeholder: 'اسم الحساب كما في الفاتورة', hidden: true, 'aria-label': 'اسم الحساب', style: 'width:240px' });
  const accPct = pctInput('', 'نسبة عمولة الحساب');
  kind.onchange = () => { supplier.hidden = kind.value !== 'supplier'; account.hidden = kind.value !== 'account'; };
  const addAcc = h('button', { class: 'btn', type: 'button', onclick: () => {
    const v = Number(accPct.value);
    if (!(v > 0 && v <= 100)) { accPct.focus(); return toast('اكتب نسبة العمولة.', 'error'); }
    if (kind.value === 'supplier') {
      const s = data.suppliers.find((x) => x.id === Number(supplier.value));
      if (!s) return toast('اختر المورد.', 'error');
      extra = [...extra.filter((x) => !(x.kind === 'supplier' && x.supplier_id === s.id)), { kind: 'supplier', supplier_id: s.id, name: s.name, pct: v }];
    } else {
      const name = account.value.trim();
      if (!name) return toast('اكتب اسم الحساب.', 'error');
      extra = [...extra.filter((x) => !(x.kind === 'account' && x.name.toLowerCase() === name.toLowerCase())), { kind: 'account', name, pct: v }];
    }
    accPct.value = ''; account.value = ''; supplier.value = ''; drawExtra();
  } }, 'إضافة');

  const dialog = h('dialog', { class: 'dialog comm', style: 'max-width:760px;width:94vw' });
  dialog.append(
    h('h3', {}, 'إعداد العمولات'),
    h('p', { class: 'muted' }, 'العمولة نسبة من قيمة سطر البيع وتُحسب للمستخدم الذي باع. إن انطبق أكثر من سبب على السطر تُحسب النسبة الأعلى مرة واحدة.'),
    h('h4', {}, 'المواد قريبة الانتهاء'),
    h('div', { style: 'display:flex;gap:8px;align-items:center;flex-wrap:wrap' }, 'مادة تنتهي خلال', days, 'يوماً من تاريخ البيع: عمولة', nearPct, '%', h('span', { class: 'muted' }, '(صفر = بلا عمولة)')),
    h('h4', {}, 'عمولة على حساب'),
    h('div', { style: 'display:flex;gap:8px;align-items:center;flex-wrap:wrap;margin-bottom:8px' }, kind, supplier, account, accPct, '%', addAcc),
    extraBox,
    h('h4', {}, 'عمولة على مواد بعينها'),
    h('div', { style: 'display:flex;gap:8px;align-items:center;margin-bottom:8px' }, newItemPct, '%', h('div', { style: 'flex:1' }, picker.el)),
    itemsBox,
    h('div', { class: 'actions', style: 'margin-top:14px;display:flex;gap:8px' },
      h('button', { class: 'btn primary', type: 'button', onclick: async () => {
        const rules = [{ kind: 'near', days: Number(days.value), pct: Number(nearPct.value) || 0 }, ...extra.map((r) => ({ kind: r.kind, pct: r.pct, supplier_id: r.supplier_id, name: r.name }))];
        try { await api.put('/api/commission/rules', { rules }); changed.any = true; toast('حُفظت قواعد العمولة. تسري على المبيعات من اليوم.'); dialog.close(); } catch (err) { toast(err.message, 'error'); }
      } }, 'حفظ'),
      h('button', { class: 'btn', type: 'button', onclick: () => dialog.close() }, 'إغلاق')));
  dialog.addEventListener('close', () => { dialog.remove(); if (changed.any) onChange?.(); });
  drawExtra(); drawItems();
  document.body.append(dialog); dialog.showModal();
}
