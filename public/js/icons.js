// أيقونات خطية موحدة للبرنامج (بلا مكتبات). icon(name) يعيد عنصر SVG.
// autoIcons يضيف الأيقونة المناسبة تلقائياً لأي زر حسب أول كلمة في نصه، فتتوحد الأيقونات في كل الشاشات.
const P = {
  plus: 'M12 5v14M5 12h14',
  edit: 'M4 20h4L19 9l-4-4L4 16v4zM14 6l4 4',
  trash: 'M5 7h14M10 7V4h4v3M7 7l1 13h8l1-13',
  save: 'M5 4h11l3 3v13H5zM8 4v5h7V4M8 20v-6h8v6',
  undo: 'M9 7L4 12l5 5M4 12h11a5 5 0 010 10h-2',
  print: 'M7 9V4h10v5M7 17H4v-7h16v7h-3M7 14h10v6H7z',
  search: 'M11 4a7 7 0 100 14 7 7 0 000-14zM20 20l-4-4',
  close: 'M6 6l12 12M18 6L6 18',
  refresh: 'M20 11a8 8 0 10-2.3 6.3M20 4v7h-7',
  eye: 'M2 12s4-7 10-7 10 7 10 7-4 7-10 7S2 12 2 12zM12 9a3 3 0 100 6 3 3 0 000-6z',
  list: 'M8 6h12M8 12h12M8 18h12M4 6h.01M4 12h.01M4 18h.01',
  camera: 'M4 8h3l2-3h6l2 3h3v11H4zM12 10a4 4 0 100 8 4 4 0 000-8z',
  spark: 'M12 3l2 6 6 2-6 2-2 6-2-6-6-2 6-2zM19 3v4M17 5h4',
  shield: 'M12 3l8 3v6c0 5-3.5 8-8 9-4.5-1-8-4-8-9V6zM9 12l2 2 4-4',
  info: 'M12 3a9 9 0 100 18 9 9 0 000-18zM12 11v6M12 7.5v.5',
  cart: 'M3 4h3l2.5 11h10L21 7H7M9 20a1 1 0 100-2 1 1 0 000 2zM18 20a1 1 0 100-2 1 1 0 000 2z',
  truck: 'M3 6h11v10H3zM14 9h4l3 3v4h-7M7 19a2 2 0 100-4 2 2 0 000 4zM17 19a2 2 0 100-4 2 2 0 000 4z',
  swap: 'M7 7h13l-3-3M17 17H4l3 3',
  file: 'M6 3h8l4 4v14H6zM14 3v4h4M9 12h6M9 16h6',
  box: 'M3 8l9-5 9 5v8l-9 5-9-5zM3 8l9 5 9-5M12 13v8',
  gear: 'M12 9a3 3 0 100 6 3 3 0 000-6zM19 12l2-1-1-3-2 .5-1.5-1.5.5-2-3-1-1 2h-2L9 3 6 4l.5 2L5 7.5 3 7 2 10l2 1v2l-2 1 1 3 2-.5L6.5 18 6 20l3 1 1-2h2l1 2 3-1-.5-2 1.5-1.5 2 .5 1-3-2-1z',
  chart: 'M4 20V4M4 20h16M8 16v-5M12 16V8M16 16v-3',
  bell: 'M6 16V11a6 6 0 1112 0v5l2 2H4zM10 20h4',
  help: 'M12 3a9 9 0 100 18 9 9 0 000-18zM9.5 9.5a2.5 2.5 0 114 2c-1 .7-1.5 1.2-1.5 2.5M12 17v.5',
  download: 'M12 4v11M7 11l5 5 5-5M5 20h14',
  upload: 'M12 16V5M7 9l5-5 5 5M5 20h14',
  check: 'M5 12l5 5 9-10',
  arrowR: 'M5 12h14M13 6l6 6-6 6',
  arrowL: 'M19 12H5M11 6l-6 6 6 6',
  cash: 'M3 7h18v10H3zM12 9.5a2.5 2.5 0 100 5 2.5 2.5 0 000-5zM6 10v4M18 10v4',
  image: 'M4 5h16v14H4zM4 16l5-5 4 4 3-3 4 4M9 9.5a1 1 0 100-2 1 1 0 000 2z',
  history: 'M4 12a8 8 0 108-8 8 8 0 00-6 2.7M4 4v4h4M12 8v4l3 2',
};

export function icon(name) {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('aria-hidden', 'true');
  svg.setAttribute('class', 'ico');
  const p = document.createElementNS('http://www.w3.org/2000/svg', 'path');
  p.setAttribute('d', P[name] || P.info);
  svg.append(p);
  return svg;
}

// أول كلمة في نص الزر ← الأيقونة.
const BY_WORD = {
  جديد: 'plus', إضافة: 'plus', أضف: 'plus', فاتورة: 'file', تعديل: 'edit', عدّل: 'edit', حذف: 'trash', إزالة: 'trash', حفظ: 'save', تنفيذ: 'check',
  تراجع: 'undo', إلغاء: 'undo', طباعة: 'print', بحث: 'search', إغلاق: 'close', تحديث: 'refresh', عرض: 'eye', القائمة: 'list', قراءة: 'camera', تصوير: 'camera',
  فحص: 'shield', معلومات: 'info', حركة: 'history', سند: 'swap', آخر: 'history', اسأل: 'spark', إرشاد: 'spark', اختيار: 'upload', تصدير: 'download',
  جرد: 'check', دمج: 'swap', سحب: 'refresh', تنزيل: 'download', تأمين: 'shield', إرسال: 'upload', تحصيل: 'cash', نقدي: 'cash', بطاقة: 'cash', إدخالها: 'check', محاولة: 'refresh',
};

export const NAV_ICONS = {
  assistant: 'spark', sales: 'cart', purchases: 'truck', returns: 'swap', invoices: 'file', items: 'box', definitions: 'gear', reports: 'chart', stocktake: 'check', cash: 'cash', accounts: 'list', insurance: 'shield', accounting: 'file', einvoice: 'upload',
};

function decorate(btn) {
  if (btn.dataset.ico || btn.querySelector('svg')) return;
  btn.dataset.ico = '1';
  const word = (btn.textContent || '').trim().split(/\s+/)[0];
  const name = BY_WORD[word];
  if (name) btn.prepend(icon(name));
}

export function autoIcons(root = document.body) {
  const scan = (node) => {
    if (node.nodeType !== 1) return;
    if (node.matches?.('.btn')) decorate(node);
    node.querySelectorAll?.('.btn').forEach(decorate);
  };
  scan(root);
  new MutationObserver((list) => list.forEach((m) => m.addedNodes.forEach(scan))).observe(root, { childList: true, subtree: true });
}
