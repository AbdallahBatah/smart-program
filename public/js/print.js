import { lookups } from './api.js';
import { h, money, formatDate, toast } from './ui.js';
import { einvQr } from './jofotara-ui.js';

const PAY = { cash: 'نقدي', card: 'بطاقة', cliq: 'CLIQ', wallet: 'محفظة', credit: 'ذمم', insurance: 'تأمين', split: 'مقسّم', loan: 'إعارة' };
const UNIT = { strip: 'شريط', pill: 'حبة' };

// يبني ورقة الطباعة: إيصال حراري 80mm أو صفحة A4.
function paper(doc, format) {
  const isSale = doc.type === 'sale' || doc.type === 'sale_return';
  const thermal = format === 'thermal';
  const row = (label, value, strong = false) => h('div', { class: `p-row ${strong ? 'strong' : ''}` }, h('span', {}, label), h('span', { class: 'num' }, value));
  return h('div', { class: `paper ${thermal ? 'thermal' : 'a4'}` },
    h('div', { class: 'p-head' },
      lookups.settings.pharmacy_logo ? h('img', { class: 'p-logo', src: lookups.settings.pharmacy_logo, alt: '' }) : null,
      h('div', { class: 'p-name' }, lookups.settings.pharmacy_name || 'الصيدلية'),
      lookups.settings.pharmacy_address ? h('div', { class: 'p-contact' }, lookups.settings.pharmacy_address) : null,
      lookups.settings.pharmacy_phone ? h('div', { class: 'p-contact num' }, lookups.settings.pharmacy_phone) : null,
      h('div', {}, doc.type_label),
      h('div', { class: 'num' }, doc.number)),
    h('div', { class: 'p-meta' },
      row('التاريخ', formatDate(doc.doc_date)),
      isSale ? (doc.party_name ? row('الحساب', doc.party_name) : null) : row('المورد', doc.supplier_name || '—'),
      !isSale && doc.ref_no ? row('فاتورة المورد', doc.ref_no) : null,
      row('الدفع', PAY[doc.pay_mode] || doc.pay_mode)),
    h('table', { class: 'p-lines' },
      h('thead', {}, h('tr', {},
        h('th', {}, 'المادة'), h('th', {}, 'الكمية'),
        thermal ? null : h('th', {}, 'الانتهاء'),
        h('th', {}, 'السعر'),
        thermal ? null : h('th', {}, 'خصم'),
        h('th', {}, 'المجموع'))),
      h('tbody', {}, ...doc.lines.map((l) => h('tr', {},
        h('td', { class: 'ltr' }, l.item_name),
        h('td', { class: 'num' }, l.qty_text, l.unit ? ` ${UNIT[l.unit]}` : '', !isSale && l.bonus_base ? ` +${l.bonus_base}` : ''),
        thermal ? null : h('td', { class: 'num' }, formatDate(l.expiry)),
        h('td', { class: 'num' }, money(l.unit && l.unit_price_fils ? l.unit_price_fils : l.price_fils)),
        thermal ? null : h('td', { class: 'num' }, l.discount_pct ? `${l.discount_pct}%` : ''),
        h('td', { class: 'num' }, money(isSale ? l.net_fils : l.net_fils)))))),
    h('div', { class: 'p-totals' },
      row('المجموع', money(doc.gross_fils)),
      doc.line_discount_fils + doc.invoice_discount_fils ? row(doc.line_discount_fils + doc.invoice_discount_fils < 0 ? 'زيادة' : 'الخصم', money(Math.abs(doc.line_discount_fils + doc.invoice_discount_fils))) : null,
      row(isSale ? 'منها ضريبة' : 'الضريبة', money(doc.tax_fils)),
      row('النهائي', money(doc.total_fils), true),
      ...(doc.payments || []).map((p) => row(PAY[p.method] || p.method, money(p.amount_fils)))),
    einvQr(doc, 'p-qr'),
    h('div', { class: 'p-foot' }, isSale ? 'شكراً لزيارتكم' : (doc.notes || '')));
}

// معاينة ثم طباعة. format: thermal أو a4.
export function printDocument(doc, format = 'thermal') {
  printSheet(paper(doc, format), format);
}

// معاينة ثم طباعة أي ورقة جاهزة (عنصر .paper).
export function printSheet(sheet, format = 'a4', title = null) {
  const dialog = h('dialog', { class: 'ask print-preview' },
    h('h3', {}, title || (format === 'thermal' ? 'معاينة الإيصال الحراري' : 'معاينة صفحة A4')),
    h('div', { class: 'preview-scroll' }, sheet),
    h('div', { class: 'actions' },
      h('button', {
        class: 'btn primary', type: 'button',
        onclick: () => {
          if (window.__DEMO__) return toast('الطباعة تعمل في البرنامج الفعلي. النسخة التجريبية تعرض المعاينة فقط.', 'info');
          const root = document.getElementById('print-root');
          root.replaceChildren(sheet.cloneNode(true));
          document.body.dataset.print = format;
          window.print();
        },
      }, 'طباعة', h('kbd', {}, 'Enter')),
      h('button', { class: 'btn', type: 'button', onclick: () => dialog.close() }, 'إغلاق')));
  dialog.addEventListener('close', () => dialog.remove());
  document.body.append(dialog);
  dialog.showModal();
  dialog.querySelector('.btn.primary').focus();
}
