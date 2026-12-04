// طباعة ملصقات الباركود: اسم الصيدلية، اسم المادة، الباركود، السعر، وتاريخ الانتهاء.
import { lookups } from './api.js';
import { h, money, formatDate, toast, setChildren } from './ui.js';
import { barcodeSvg } from './barcode.js';
import { qrSvg } from './qr.js';

const SIZES = { '50x30': [50, 30], '40x25': [40, 25], '38x25': [38, 25], '60x40': [60, 40] };

function label(item, lot, code, size, kind = 'barcode') {
  const [w, hgt] = SIZES[size];
  const bars = kind === 'qr' ? qrSvg(code) : barcodeSvg(code);
  return h('div', { class: 'label', style: `width:${w}mm;height:${hgt}mm` },
    h('div', { class: 'label-pharmacy' }, lookups.settings.pharmacy_name || ''),
    h('div', { class: 'label-name ltr' }, item.name),
    bars ? h('div', { class: kind === 'qr' ? 'label-bars label-qr' : 'label-bars' }, bars) : null,
    h('div', { class: 'label-code num' }, code),
    h('div', { class: 'label-foot' },
      h('b', { class: 'num' }, `${money(lot ? lot.sale_fils : item.sale_fils)} JD`),
      lot?.expiry ? h('span', { class: 'num' }, `EXP ${formatDate(lot.expiry)}`) : null));
}

export function printLabels(item) {
  const codes = [...new Set([...(item.barcodes || []), item.code].filter(Boolean).map(String))];
  const lots = (item.lots || []).filter((l) => l.qty_base > 0);
  const code = h('select', { class: 'ltr' }, ...codes.map((c) => h('option', { value: c }, c)));
  const lot = h('select', {}, h('option', { value: '' }, 'سعر المادة بلا تاريخ انتهاء'),
    ...lots.map((l, i) => h('option', { value: i, selected: i === 0 }, `${money(l.sale_fils)} · ${l.expiry ? formatDate(l.expiry) : 'بلا تاريخ'}`)));
  const copies = h('input', { type: 'number', min: 1, max: 500, value: 1, class: 'num', style: 'width:90px' });
  const size = h('select', {}, ...Object.keys(SIZES).map((s) => h('option', { value: s }, `${s.replace('x', ' × ')} مم`)));
  const kind = h('select', {}, h('option', { value: 'barcode' }, 'باركود خطي'), h('option', { value: 'qr' }, 'رمز QR'));
  const preview = h('div', { class: 'label-preview' });
  const build = () => label(item, lot.value === '' ? null : lots[Number(lot.value)], code.value, size.value, kind.value);
  const draw = () => setChildren(preview, build());
  for (const el of [code, lot, size, kind]) el.onchange = draw;
  const dialog = h('dialog', { class: 'ask', style: 'width:min(520px,94vw)' },
    h('h3', {}, 'طباعة ملصقات الباركود'),
    h('div', { class: 'fields' },
      h('div', { class: 'field w6' }, h('label', {}, 'الباركود'), code),
      h('div', { class: 'field w6' }, h('label', {}, 'السعر وتاريخ الانتهاء'), lot),
      h('div', { class: 'field w6' }, h('label', {}, 'نوع الرمز'), kind),
      h('div', { class: 'field w6' }, h('label', {}, 'مقاس الملصق'), size),
      h('div', { class: 'field w6' }, h('label', {}, 'عدد الملصقات'), copies)),
    preview,
    /^\d+$/.test(codes[0] || '') ? null : h('p', { class: 'muted' }, 'الباركود غير رقمي، فيُطبع رقمه نصاً بلا خطوط.'),
    h('div', { class: 'actions' },
      h('button', { class: 'btn primary', type: 'button', onclick: () => {
        if (window.__DEMO__) return toast('الطباعة تعمل في البرنامج الفعلي. هنا المعاينة فقط.', 'info');
        const n = Math.min(Math.max(Number(copies.value) || 1, 1), 500);
        const [w, hgt] = SIZES[size.value];
        let style = document.getElementById('label-page-style');
        if (!style) { style = h('style', { id: 'label-page-style' }); document.head.append(style); }
        style.textContent = `@media print { body[data-print="labels"] { width: ${w}mm; } @page { size: ${w}mm ${hgt}mm; margin: 0; } }`;
        document.getElementById('print-root').replaceChildren(...Array.from({ length: n }, build));
        document.body.dataset.print = 'labels';
        window.print();
        style.textContent = '';
      } }, 'طباعة'),
      h('button', { class: 'btn', type: 'button', onclick: () => dialog.close() }, 'إغلاق')));
  dialog.addEventListener('close', () => dialog.remove());
  document.body.append(dialog);
  dialog.showModal();
  draw();
}
