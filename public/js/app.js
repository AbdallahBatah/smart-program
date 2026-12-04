import { lookups, refreshLookups } from './api.js';
import { h, toast, setChildren } from './ui.js';
import { itemsPage } from './pages/items.js';
import { definitionsPage } from './pages/definitions.js';
import { purchasesPage } from './pages/purchases.js';
import { salesPage } from './pages/sales.js';
import { invoicesPage } from './pages/documents.js';
import { vouchersPage } from './pages/vouchers.js';
import { assistantPage } from './pages/assistant.js';
import { reportsPage } from './pages/reports.js';
import { stocktakePage } from './pages/stocktake.js';
import { cashPage } from './pages/cash.js';
import { accountsPage } from './pages/accounts.js';
import { insurancePage } from './pages/insurance.js';
import { accountingPage } from './pages/accounting.js';
import { icon, autoIcons, NAV_ICONS } from './icons.js';
import { session, can, loadSession, loginScreen } from './auth-ui.js';

// الصلاحية المطلوبة لكل شاشة.
const ROUTE_PERM = { assistant: 'reports', sales: 'sales', purchases: 'purchases', returns: 'returns', cash: 'cash', accounts: 'cash', insurance: 'insurance', accounting: 'accounting', stocktake: 'stocktake', reports: 'reports' };
import { openHelp } from './help.js';
import { api } from './api.js';
import { notifications, onNotification } from './ui.js';

const routes = { assistant: assistantPage, sales: salesPage, purchases: purchasesPage, returns: vouchersPage, invoices: invoicesPage, items: itemsPage, definitions: definitionsPage, reports: reportsPage, stocktake: stocktakePage, cash: cashPage, accounts: accountsPage, insurance: insurancePage, accounting: accountingPage };
const HOME = 'sales';
const view = document.getElementById('view');
let cleanup = null;
let currentRoute = HOME;
let systemAlerts = [];

// أيقونات القائمة والأزرار.
document.querySelectorAll('.nav a').forEach((a) => a.prepend(icon(NAV_ICONS[a.dataset.route] || 'file')));
document.getElementById('alerts-btn').prepend(icon('bell'));
document.getElementById('help-btn').prepend(icon('help'));
autoIcons();

function showPharmacyName() {
  const name = lookups.settings.pharmacy_name || 'الصيدلية';
  document.getElementById('pharmacy-name').textContent = name;
  const logo = document.getElementById('pharmacy-logo');
  logo.hidden = !lookups.settings.pharmacy_logo;
  if (lookups.settings.pharmacy_logo) logo.src = lookups.settings.pharmacy_logo;
  document.getElementById('brand-mark').style.display = lookups.settings.pharmacy_logo ? 'none' : '';
  document.title = `${name} | نظام الإدارة`;
}

async function render() {
  let route = (location.hash.replace(/^#\/?/, '') || HOME).split('/')[0];
  const allowed = (r) => (r === 'definitions' ? can('definitions') || can('users') : can(ROUTE_PERM[r]));
  if (!routes[route] || !allowed(route)) route = ['sales', ...Object.keys(routes)].find((r) => allowed(r) && r !== 'definitions') || 'items';
  const page = routes[route];
  currentRoute = route;
  refreshAlerts();
  document.querySelectorAll('.nav a').forEach((a) => a.classList.toggle('active', a.dataset.route === route));
  if (cleanup) cleanup();
  view.replaceChildren();
  cleanup = (await page(view, { onLookupsChanged: showPharmacyName })) || null;
}

function tickClock() {
  const now = new Date();
  document.getElementById('clock').textContent = now.toLocaleDateString('ar-JO', {
    weekday: 'long', day: 'numeric', month: 'numeric', year: 'numeric', numberingSystem: 'latn',
  });
}

// تنبيهات النظام (منتهي، حد الطلب، استحقاقات) تظهر كعدد على زر التنبيهات.
async function refreshAlerts() {
  try {
    systemAlerts = (await api.get('/api/alerts')).alerts;
  } catch {
    systemAlerts = [];
  }
  const badge = document.getElementById('alerts-badge');
  badge.hidden = !systemAlerts.length;
  badge.textContent = systemAlerts.length;
  badge.classList.toggle('bad', systemAlerts.some((a) => a.level === 'error'));
}

const KIND_LABEL = { success: 'تم', error: 'خطأ', warning: 'تنبيه', info: 'معلومة' };
const KIND_TAG = { success: 'ok', error: 'bad', warning: 'warn', info: 'info' };

function openAlerts() {
  const root = document.getElementById('drawer-root');
  if (root.querySelector('.alerts-drawer')) return root.replaceChildren();
  const close = () => { document.removeEventListener('keydown', onKey, true); stop(); root.replaceChildren(); };
  const onKey = (e) => { if (e.key === 'Escape') { e.stopPropagation(); close(); } };
  const body = h('div', { class: 'drawer-body' });
  const time = (d) => d.toLocaleTimeString('ar-JO', { hour: '2-digit', minute: '2-digit', numberingSystem: 'latn' });
  const draw = () => setChildren(body,
    h('section', { class: 'card' }, h('h3', {}, 'تنبيهات النظام'),
      systemAlerts.length
        ? h('ul', { class: 'alert-list' }, ...systemAlerts.map((a) => h('li', {},
            h('span', { class: `tag ${KIND_TAG[a.level]}` }, KIND_LABEL[a.level]), h('span', { class: 'grow' }, a.text),
            h('a', { class: 'btn small', href: `#${a.route}`, onclick: close }, 'فتح'))))
        : h('p', { class: 'muted', style: 'margin:0' }, 'لا تنبيهات: لا مواد منتهية ولا مواد عند حد الطلب ولا فواتير مستحقة.')),
    h('section', { class: 'card' }, h('h3', {}, 'إشعارات هذه الجلسة'),
      notifications.length
        ? h('ul', { class: 'alert-list' }, ...notifications.map((n) => h('li', {},
            h('span', { class: `tag ${KIND_TAG[n.kind]}` }, KIND_LABEL[n.kind]), h('span', { class: 'grow' }, n.message), h('span', { class: 'muted num' }, time(n.at)))))
        : h('p', { class: 'muted', style: 'margin:0' }, 'لا إشعارات بعد. تظهر هنا نتيجة كل عملية تنفذها.')));
  const stop = onNotification(draw);
  document.addEventListener('keydown', onKey, true);
  draw();
  setChildren(root, h('div', { class: 'scrim', onclick: close }),
    h('div', { class: 'drawer alerts-drawer', role: 'dialog', 'aria-modal': 'true', 'aria-label': 'التنبيهات' },
      h('div', { class: 'drawer-head' }, h('h2', {}, 'التنبيهات'), h('div', { class: 'spacer' }), h('button', { class: 'btn ghost', onclick: close }, 'إغلاق', h('kbd', {}, 'Esc'))),
      body));
}

async function boot() {
  try {
    await loadSession();
    if (session.has_users && !session.user) {
      // الإعدادات العامة (الاسم والشعار) لا تُحمَّل قبل الدخول.
      return loginScreen();
    }
    await refreshLookups();
  } catch (err) {
    setChildren(view, 
      h('div', { class: 'empty' },
        h('h2', {}, 'تعذّر تحميل البيانات'),
        h('p', {}, err.message),
        h('button', { class: 'btn primary', onclick: boot }, 'إعادة المحاولة'))
    );
    return;
  }
  showPharmacyName();
  // إخفاء الشاشات التي لا يملك المستخدم صلاحيتها، وإظهار اسمه وزر الخروج.
  document.querySelectorAll('.nav a').forEach((a) => { a.hidden = !can(ROUTE_PERM[a.dataset.route]) || (a.dataset.route === 'definitions' && !can('definitions') && !can('users')); });
  document.body.classList.toggle('no-cost', !can('see_cost'));
  if (session.user) {
    document.querySelector('.side-tools').append(h('button', { class: 'side-btn', type: 'button', title: 'تسجيل الخروج', onclick: async () => { await api.post('/api/logout'); location.reload(); } },
      icon('undo'), `خروج (${session.user.name})`));
  }
  tickClock();
  setInterval(tickClock, 60_000);
  window.addEventListener('hashchange', render);
  document.getElementById('help-btn').addEventListener('click', () => openHelp(currentRoute));
  document.getElementById('alerts-btn').addEventListener('click', openAlerts);
  document.addEventListener('keydown', (e) => {
    if (e.key === 'F1') { e.preventDefault(); if (!document.querySelector('dialog[open]')) openHelp(currentRoute); }
  });
  // بعد كل عملية ناجحة تتغير أرصدة وتواريخ، فتُحدَّث التنبيهات.
  onNotification(() => { if (notifications[0]?.kind === 'success') refreshAlerts(); });
  render().catch((err) => toast(err.message, 'error'));
}

boot();
