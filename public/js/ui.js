import { fromFils } from './pricing.js';

// ينشئ عنصر DOM: h('div', { class: 'x', onclick: fn }, 'نص', عنصر)
export function h(tag, attrs = {}, ...children) {
  const el = document.createElement(tag);
  for (const [key, value] of Object.entries(attrs || {})) {
    if (value === null || value === undefined || value === false) continue;
    if (key.startsWith('on') && typeof value === 'function') el.addEventListener(key.slice(2), value);
    else if (key === 'class') el.className = value;
    else if (key === 'dataset') Object.assign(el.dataset, value);
    else if (key in el && key !== 'list') el[key] = value;
    else el.setAttribute(key, value === true ? '' : value);
  }
  for (const child of children.flat()) {
    if (child === null || child === undefined || child === false) continue;
    el.append(child instanceof Node ? child : document.createTextNode(String(child)));
  }
  return el;
}

// يستبدل محتوى العنصر متجاهلاً null و false، لأن replaceChildren يطبعها كنص.
export function setChildren(el, ...children) {
  el.replaceChildren(...children.flat().filter((c) => c !== null && c !== undefined && c !== false));
}

export const money = (fils) => (fils === null || fils === undefined ? '—' : fromFils(fils));

export function qty(value) {
  if (!value) return '0';
  return Number.isInteger(value) ? String(value) : value.toFixed(3).replace(/0+$/, '').replace(/\.$/, '');
}

export function formatDate(iso) {
  if (!iso) return '—';
  const [y, m, d] = iso.slice(0, 10).split('-');
  return `${d}/${m}/${y}`;
}

// سجل إشعارات الجلسة: كل رسالة تظهر للمستخدم تُحفظ هنا ليراجعها من زر التنبيهات.
export const notifications = [];
const listeners = new Set();
export function onNotification(fn) {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

const TOAST_ICON = { success: '✓', error: '✕', warning: '!', info: 'i' };
const TOAST_MS = { success: 3500, info: 4000, warning: 6500, error: 7500 };

// إشعار للمستخدم. الأنواع: success (أخضر بعلامة صح)، error، warning، info.
export function toast(message, kind = 'success') {
  if (!TOAST_ICON[kind]) kind = 'info';
  const el = h('div', { class: `toast ${kind}`, role: kind === 'error' ? 'alert' : 'status' },
    h('span', { class: 'toast-icon', 'aria-hidden': 'true' }, TOAST_ICON[kind]),
    h('span', { class: 'toast-text' }, message),
    h('button', { class: 'toast-close', type: 'button', 'aria-label': 'إغلاق الإشعار', onclick: () => el.remove() }, '×'));
  document.getElementById('toasts').append(el);
  setTimeout(() => el.remove(), TOAST_MS[kind]);
  notifications.unshift({ message, kind, at: new Date() });
  if (notifications.length > 50) notifications.pop();
  for (const fn of listeners) fn();
}

// حوار تأكيد. يعيد true عند الموافقة.
export function confirmDialog({ title, message, confirmLabel, danger = false }) {
  return new Promise((resolve) => {
    const dialog = h('dialog', { class: 'ask' },
      h('h3', {}, title),
      h('p', {}, message),
      h('div', { class: 'actions' },
        h('button', { class: `btn ${danger ? 'danger' : 'primary'}`, onclick: () => dialog.close('yes') }, confirmLabel),
        h('button', { class: 'btn', onclick: () => dialog.close('no') }, 'تراجع')
      )
    );
    dialog.addEventListener('close', () => {
      dialog.remove();
      resolve(dialog.returnValue === 'yes');
    });
    document.body.append(dialog);
    dialog.showModal();
  });
}

// حوار إدخال نص واحد. save تعيد وعداً، وأي خطأ منها يظهر داخل الحوار.
export function promptDialog({ title, label, value = '', saveLabel = 'حفظ', save }) {
  return new Promise((resolve) => {
    const input = h('input', { type: 'text', value, autocomplete: 'off' });
    const error = h('div', { class: 'err' });
    const form = h('form', {
      onsubmit: async (e) => {
        e.preventDefault();
        try {
          const result = await save(input.value.trim());
          dialog.close();
          resolve(result);
        } catch (err) {
          error.textContent = err.message;
          input.classList.add('invalid');
          input.focus();
        }
      },
    },
      h('h3', {}, title),
      h('div', { class: 'field w12' }, h('label', {}, label), input, error),
      h('div', { class: 'actions' },
        h('button', { class: 'btn primary', type: 'submit' }, saveLabel),
        h('button', { class: 'btn', type: 'button', onclick: () => { dialog.close(); resolve(null); } }, 'تراجع')
      )
    );
    const dialog = h('dialog', { class: 'ask' }, form);
    dialog.addEventListener('close', () => dialog.remove());
    dialog.addEventListener('cancel', () => resolve(null));
    document.body.append(dialog);
    dialog.showModal();
    input.select();
  });
}

export function debounce(fn, ms = 220) {
  let timer;
  return (...args) => {
    clearTimeout(timer);
    timer = setTimeout(() => fn(...args), ms);
  };
}

// حوار اختيار من قائمة (تشغيلات، بدائل). options: [{ value, cells: [td...] }]. يعيد القيمة أو null.
export function chooseOption({ title, message, options, emptyLabel = 'لا خيارات.' }) {
  return new Promise((resolve) => {
    const dialog = h('dialog', { class: 'ask', style: 'width:min(560px,94vw)' },
      h('h3', {}, title), message ? h('p', { class: 'muted' }, message) : null,
      options.length
        ? h('table', { class: 'mini' }, h('tbody', {}, ...options.map((o, i) => h('tr', {
            tabIndex: 0, style: 'cursor:pointer', onclick: () => dialog.close(String(i)),
            onkeydown: (e) => { if (e.key === 'Enter') dialog.close(String(i)); },
          }, ...o.cells))))
        : h('p', {}, emptyLabel),
      h('div', { class: 'actions' }, h('button', { class: 'btn', type: 'button', onclick: () => dialog.close('') }, 'إغلاق')));
    dialog.addEventListener('close', () => {
      dialog.remove();
      resolve(dialog.returnValue === '' ? null : options[Number(dialog.returnValue)]?.value ?? null);
    });
    document.body.append(dialog);
    dialog.showModal();
    dialog.querySelector('tr[tabindex]')?.focus();
  });
}
