// صيغة التاريخ في كل البرنامج: يوم-شهر-سنة (30-12-2026).
// حقول التاريخ الأصلية يعرضها المتصفح بترتيب نظام التشغيل، فيُستبدل عرضها بخانة نصية تكتب فيها يوم ثم شهر ثم سنة،
// ويبقى الحقل الأصلي يحمل القيمة (سنة-شهر-يوم) لباقي البرنامج، مع زر تقويم.
const pad = (n) => String(n).padStart(2, '0');
const show = (iso) => (/^\d{4}-\d{2}-\d{2}$/.test(iso || '') ? `${iso.slice(8)}-${iso.slice(5, 7)}-${iso.slice(0, 4)}` : '');
const DIGITS = { '٠': '0', '١': '1', '٢': '2', '٣': '3', '٤': '4', '٥': '5', '٦': '6', '٧': '7', '٨': '8', '٩': '9' };

// يقبل: 30-12-2026، 30/12/26، 30.12.2026، 30122026، 301226، ويوماً وشهراً فقط (السنة الحالية).
export function parseDayFirst(text) {
  const clean = String(text || '').trim().replace(/[٠-٩]/g, (d) => DIGITS[d]);
  if (!clean) return '';
  let d; let m; let y;
  const parts = clean.split(/[^0-9]+/).filter(Boolean);
  if (parts.length === 1 && /^\d{6}$|^\d{8}$/.test(parts[0])) { d = parts[0].slice(0, 2); m = parts[0].slice(2, 4); y = parts[0].slice(4); }
  else if (parts.length === 1 && /^\d{4}$/.test(parts[0])) { d = parts[0].slice(0, 2); m = parts[0].slice(2, 4); y = String(new Date().getFullYear()); }
  else if (parts.length === 2) { [d, m] = parts; y = String(new Date().getFullYear()); }
  else if (parts.length === 3) { [d, m, y] = parts; if (d.length === 4) [d, y] = [y, d]; }
  else return null;
  if (y.length === 2) y = `20${y}`;
  const day = Number(d); const month = Number(m); const year = Number(y);
  if (!(year >= 1900 && year <= 2200 && month >= 1 && month <= 12 && day >= 1)) return null;
  if (day > new Date(year, month, 0).getDate()) return null;
  return `${year}-${pad(month)}-${pad(day)}`;
}

const native = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value');

function enhance(el) {
  if (el.dataset.dmy) return;
  el.dataset.dmy = '1';
  const text = document.createElement('input');
  text.type = 'text';
  text.inputMode = 'numeric';
  text.autocomplete = 'off';
  text.placeholder = 'يوم-شهر-سنة';
  text.className = `${el.className} dmy num ltr`.trim();
  text.maxLength = 10;
  for (const a of ['aria-label', 'title']) if (el.hasAttribute(a)) text.setAttribute(a, el.getAttribute(a));
  const button = document.createElement('button');
  button.type = 'button';
  button.className = 'dmy-cal';
  button.tabIndex = -1;
  button.title = 'اختر من التقويم';
  button.setAttribute('aria-label', 'اختر من التقويم');
  button.innerHTML = '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2"><rect x="3" y="5" width="18" height="16" rx="2"/><path d="M3 10h18M8 3v4M16 3v4"/></svg>';
  const wrap = document.createElement('span');
  wrap.className = 'dmy-wrap';
  if (el.style.cssText) { wrap.style.cssText = el.style.cssText; el.style.cssText = ''; }
  el.parentNode.insertBefore(wrap, el);
  wrap.append(text, button, el);
  el.classList.add('dmy-native');
  el.tabIndex = -1;
  el.setAttribute('aria-hidden', 'true');

  const sync = () => { const iso = native.get.call(el); if (iso || !text.classList.contains('invalid')) { text.value = show(iso); text.classList.remove('invalid'); } text.disabled = el.disabled; button.disabled = el.disabled; };
  // أي كود يكتب في الحقل الأصلي (سنة-شهر-يوم) ينعكس على الخانة الظاهرة.
  Object.defineProperty(el, 'value', { configurable: true, get: () => native.get.call(el), set: (v) => { native.set.call(el, v); sync(); } });
  el.focus = () => text.focus();
  el.select = () => text.select();
  new MutationObserver(sync).observe(el, { attributes: true, attributeFilter: ['disabled'] });
  el.addEventListener('change', sync);
  el.addEventListener('input', sync);

  const commit = () => {
    const iso = parseDayFirst(text.value);
    // تاريخ غير صحيح: الخانة بالأحمر والقيمة تُفرَّغ حتى لا يُحفظ التاريخ السابق دون انتباه.
    if (iso === null) {
      if (native.get.call(el)) { native.set.call(el, ''); el.dispatchEvent(new Event('input', { bubbles: true })); el.dispatchEvent(new Event('change', { bubbles: true })); }
      text.classList.add('invalid');
      return false;
    }
    if (iso !== native.get.call(el)) {
      native.set.call(el, iso);
      el.dispatchEvent(new Event('input', { bubbles: true }));
      el.dispatchEvent(new Event('change', { bubbles: true }));
    }
    sync();
    return true;
  };
  // الفواصل تُضاف تلقائياً أثناء الكتابة: 30122026 تصبح 30-12-2026.
  const fmt = (digits) => (digits.length > 4 ? `${digits.slice(0, 2)}-${digits.slice(2, 4)}-${digits.slice(4)}` : digits.length > 2 ? `${digits.slice(0, 2)}-${digits.slice(2)}` : digits);
  text.addEventListener('input', () => {
    const raw = text.value.replace(/[٠-٩]/g, (d) => DIGITS[d]);
    const digits = raw.replace(/\D/g, '');
    // كتابة أرقام متتالية فقط: تُضاف الفاصلة بعد اليوم والشهر. من يكتب الفواصل بنفسه (5-3-29) يُترك كما كتب.
    if (digits.length && digits.length <= 8 && text.selectionStart === text.value.length && raw === fmt(digits.slice(0, -1)) + digits.slice(-1)) text.value = fmt(digits);
    else if (raw !== text.value) text.value = raw;
    text.classList.remove('invalid');
  });
  text.addEventListener('blur', commit);
  text.addEventListener('focus', () => text.select());
  // Enter يثبّت التاريخ ثم يُسلَّم للحقل الأصلي حتى تعمل اختصارات الشاشة (الانتقال للحقل التالي، الحفظ).
  text.addEventListener('keydown', (e) => {
    if (e.key !== 'Enter') return;
    if (!commit()) { e.preventDefault(); e.stopPropagation(); return; }
    const copy = new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true });
    if (!el.dispatchEvent(copy)) e.preventDefault();
    e.stopPropagation();
  });
  button.addEventListener('click', () => { try { el.showPicker(); } catch { text.focus(); } });
  sync();
}

export function installDayFirstDates(root = document) {
  const scan = (node) => {
    if (node.nodeType !== 1) return;
    if (node.matches?.('input[type="date"]')) enhance(node);
    node.querySelectorAll?.('input[type="date"]').forEach(enhance);
  };
  scan(root.body || root);
  new MutationObserver((list) => { for (const m of list) for (const n of m.addedNodes) scan(n); }).observe(root.body || root, { childList: true, subtree: true });
}
