import { api } from '../api.js';
import { h, money, formatDate, toast, setChildren } from '../ui.js';
import { toFils, fromFils } from '../pricing.js';
import { itemPicker } from '../item-picker.js';
import { openDocument } from './documents.js';

const UNAVAILABLE = 'هذه الخاصية تعمل في البرنامج الفعلي، وليست في النسخة التجريبية.';

// تعديل تشغيلة: تاريخ الانتهاء وسعر البيع. يعيد true إذا حُفظ التعديل.
export function editLot(item, lot) {
  return new Promise((resolve) => {
    if (window.__DEMO__) { toast(UNAVAILABLE, 'info'); return resolve(false); }
    const expiry = h('input', { type: 'date', value: lot.expiry || '' });
    const sale = h('input', { type: 'text', inputMode: 'decimal', class: 'num ltr', value: fromFils(lot.sale_fils) });
    const error = h('div', { class: 'err' });
    const form = h('form', {
      onsubmit: async (e) => {
        e.preventDefault();
        try {
          await api.put(`/api/lots/${lot.id}`, { expiry: expiry.value, sale_fils: toFils(sale.value) });
          toast(`عُدّلت تشغيلة «${item.name}»`);
          dialog.close();
          resolve(true);
        } catch (err) {
          error.textContent = err.message;
        }
      },
    },
      h('h3', {}, 'تعديل التشغيلة'),
      h('p', { class: 'muted ltr' }, item.name),
      h('div', { class: 'fields' },
        h('div', { class: 'field w6' }, h('label', {}, 'تاريخ الانتهاء'), expiry),
        h('div', { class: 'field w6' }, h('label', {}, 'سعر بيع العلبة'), sale)),
      h('p', { class: 'muted', style: 'font-size:12.5px;margin:8px 0 0' }, `الرصيد ${lot.qty_text}. إن طابق التاريخ والسعر تشغيلة أخرى تُدمج الكميتان.`),
      error,
      h('div', { class: 'actions' }, h('button', { class: 'btn primary', type: 'submit' }, 'حفظ التعديل'),
        h('button', { class: 'btn', type: 'button', onclick: () => { dialog.close(); resolve(false); } }, 'تراجع')));
    const dialog = h('dialog', { class: 'ask' }, form);
    dialog.addEventListener('close', () => dialog.remove());
    dialog.addEventListener('cancel', () => resolve(false));
    document.body.append(dialog);
    dialog.showModal();
    expiry.focus();
  });
}

// كشف حركة مادة: كل المستندات التي دخلت أو خرجت بها، ومنها أرشيف البرنامج القديم.
// كشف حركة مادة: كل حركاتها مع الرصيد بعد كل حركة، وفلاتر التاريخ والمستخدم والجهة.
export async function openMovements(item) {
  if (window.__DEMO__) return toast(UNAVAILABLE, 'info');
  const state = { from: '', to: '', user: '', party: '' };
  const body = h('div', {});
  const field = (label, key, type = 'text') => h('label', { class: 'rep-field' }, h('span', {}, label),
    h('input', { type, value: state[key], onchange: (e) => { state[key] = e.target.value; load(); } }));
  const dialog = h('dialog', { class: 'ask', style: 'width:min(1080px,97vw)' },
    h('h3', {}, 'كشف حركة مادة'),
    h('div', { class: 'rep-filters' }, field('من تاريخ', 'from', 'date'), field('إلى تاريخ', 'to', 'date'), field('اسم المستخدم', 'user'), field('اسم العميل أو المورد', 'party'),
      h('button', { class: 'btn', type: 'button', onclick: () => { Object.assign(state, { from: '', to: '', user: '', party: '' }); dialog.querySelectorAll('.rep-filters input').forEach((i) => { i.value = ''; }); load(); } }, 'كل الحركات')),
    body,
    h('div', { class: 'actions' }, h('button', { class: 'btn', type: 'button', onclick: () => dialog.close() }, 'إغلاق')));
  async function load() {
    let data;
    try {
      data = await api.get(`/api/items/${item.id}/movements?${new URLSearchParams(state)}`);
    } catch (err) {
      return setChildren(body, h('p', { class: 'ai-error' }, err.message));
    }
    const i = data.item;
    setChildren(body,
      h('div', { class: 'mv-head' },
        h('div', {}, h('small', {}, 'المادة'), h('b', { class: 'ltr' }, i.name)), h('div', {}, h('small', {}, 'الرمز'), h('span', { class: 'num' }, i.code || '')),
        h('div', {}, h('small', {}, 'الاسم العلمي'), h('span', { class: 'ltr' }, i.scientific || '')), h('div', {}, h('small', {}, 'المورد'), h('span', {}, i.supplier || '')),
        h('div', {}, h('small', {}, 'الضريبة'), h('span', { class: 'num' }, i.tax_pct === null || i.tax_pct === undefined ? '' : `${i.tax_pct}%`)),
        h('div', {}, h('small', {}, 'الرصيد الحالي'), h('b', { class: 'num' }, data.stock_text))),
      h('div', { class: 'saved-facts', style: 'justify-content:flex-start;margin:6px 0 12px' },
        h('div', {}, h('small', {}, 'الداخل'), h('b', { class: 'num' }, data.in_text)),
        h('div', {}, h('small', {}, 'الصادر'), h('b', { class: 'num' }, data.out_text)),
        h('div', {}, h('small', {}, 'قيمة المبيعات'), h('b', { class: 'num' }, money(data.sold_fils))),
        ...data.by_type.map((t) => h('div', {}, h('small', {}, t.type_label), h('span', { class: 'num' }, t.qty_text)))),
      data.restricted ? h('p', { class: 'muted' }, 'تظهر لك مبيعات ورديتك الحالية فقط.') : null,
      data.rows.length
        ? h('div', { style: 'max-height:50vh;overflow:auto' }, h('table', { class: 'mini' },
            h('thead', {}, h('tr', {}, h('th', {}, 'التاريخ'), h('th', {}, 'الرقم'), h('th', {}, 'النوع'),
              h('th', { class: 'end' }, 'الداخل'), h('th', { class: 'end' }, 'الصادر'), h('th', { class: 'end' }, 'الرصيد'),
              h('th', {}, 'الجهة والملاحظات'), h('th', {}, 'المستخدم'), h('th', { class: 'end' }, 'سعر الوحدة'), h('th', {}, 'تاريخ الانتهاء'))),
            h('tbody', {}, ...data.rows.map((r) => h('tr', { style: 'cursor:pointer', tabIndex: 0, title: 'فتح السند', onclick: () => { dialog.close(); openDocument(r.document_id); } },
              h('td', { class: 'num' }, formatDate(r.doc_date)), h('td', { class: 'num' }, r.number), h('td', {}, r.type_label),
              h('td', { class: 'end num' }, r.in_text), h('td', { class: 'end num' }, r.out_text), h('td', { class: 'end num' }, r.balance_text),
              h('td', {}, [r.supplier_name || r.party_name, r.notes].filter(Boolean).join(' - ')), h('td', {}, r.user_name || ''),
              h('td', { class: 'end num' }, money(r.unit_price_fils || r.price_fils)), h('td', { class: 'num' }, formatDate(r.expiry)))))),
          data.count > data.rows.length ? h('p', { class: 'muted' }, `يُعرض أحدث ${data.rows.length} حركة من ${data.count}. ضيّق الفترة لرؤية الأقدم.`) : null)
        : h('p', { class: 'muted' }, 'لا حركات على هذه المادة بهذه الفلاتر.'));
  }
  dialog.addEventListener('close', () => dialog.remove());
  document.body.append(dialog);
  dialog.showModal();
  load();
}

// فحص سعر: يقرأ الباركود ويعرض السعر ووحدات التجزئة والرصيد والبدائل، بلا إنشاء فاتورة.
export function openPriceCheck() {
  const result = h('div', {});
  const picker = itemPicker({
    placeholder: 'امسح الباركود أو اكتب اسم المادة ثم Enter',
    onPick: (item) => {
      const now = new Date().toISOString().slice(0, 10);
      const offer = item.offer_fils && item.offer_from <= now && item.offer_to >= now ? item.offer_fils : null;
      const alternatives = (item.alternatives || []).filter((a) => !a.excluded && a.qty_base > 0);
      setChildren(result,
        h('div', { class: 'price-card' },
          h('div', { class: 'ltr', style: 'font-weight:700;font-size:16px' }, item.name),
          item.scientific_name ? h('div', { class: 'muted ltr' }, item.scientific_name) : null,
          h('div', { class: 'price-big num' }, money(offer ?? item.sale_fils), offer ? h('span', { class: 'tag ok', style: 'margin-inline-start:8px' }, 'عرض') : null),
          h('div', { class: 'saved-facts', style: 'justify-content:flex-start;margin:8px 0 0' },
            item.strip_fils ? h('div', {}, h('small', {}, 'الشريط'), h('b', { class: 'num' }, money(item.strip_fils))) : null,
            item.pill_fils ? h('div', {}, h('small', {}, item.retail_unit_unknown ? 'وحدة التجزئة' : 'الحبة'), h('b', { class: 'num' }, money(item.pill_fils))) : null,
            h('div', {}, h('small', {}, 'الرصيد'), h('b', { class: 'num' }, item.stock_text)),
            h('div', {}, h('small', {}, 'الضريبة'), h('b', { class: 'num' }, `${item.tax_pct}%`)))),
        item.lots.length
          ? h('table', { class: 'mini', style: 'margin-top:10px' },
              h('thead', {}, h('tr', {}, h('th', {}, 'الانتهاء'), h('th', { class: 'end' }, 'الرصيد'), h('th', { class: 'end' }, 'السعر'))),
              h('tbody', {}, ...item.lots.map((l) => h('tr', {},
                h('td', { class: 'num' }, formatDate(l.expiry), l.expiry && l.expiry < now ? h('span', { class: 'tag bad', style: 'margin-inline-start:6px' }, 'منتهي') : null),
                h('td', { class: 'end num' }, l.qty_text), h('td', { class: 'end num' }, money(l.sale_fils))))))
          : h('p', { class: 'muted' }, 'لا رصيد لهذه المادة.'),
        alternatives.length
          ? h('div', { style: 'margin-top:10px' }, h('b', {}, 'بدائل متوفرة'),
              h('table', { class: 'mini' }, h('tbody', {}, ...alternatives.map((a) => h('tr', {},
                h('td', { class: 'ltr' }, a.name), h('td', { class: 'end num' }, `رصيد ${a.stock_text}`), h('td', { class: 'end num' }, h('b', {}, money(a.sale_fils))))))))
          : null);
    },
  });
  const dialog = h('dialog', { class: 'ask', style: 'width:min(620px,96vw);min-height:300px' },
    h('h3', {}, 'فحص سعر'), picker.el, h('div', { style: 'margin-top:12px' }, result),
    h('div', { class: 'actions' }, h('button', { class: 'btn', type: 'button', onclick: () => dialog.close() }, 'إغلاق', h('kbd', {}, 'Esc'))));
  dialog.addEventListener('close', () => dialog.remove());
  document.body.append(dialog);
  dialog.showModal();
  picker.focus();
}
