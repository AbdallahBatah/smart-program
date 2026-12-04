import { lookups, refreshLookups } from './api.js';
import { h, toast, setChildren } from './ui.js';
import { itemsPage } from './pages/items.js';
import { definitionsPage } from './pages/definitions.js';
import { purchasesPage } from './pages/purchases.js';
import { salesPage } from './pages/sales.js';
import { invoicesPage } from './pages/documents.js';

const routes = { sales: salesPage, purchases: purchasesPage, invoices: invoicesPage, items: itemsPage, definitions: definitionsPage };
const HOME = 'sales';
const view = document.getElementById('view');
let cleanup = null;

function showPharmacyName() {
  const name = lookups.settings.pharmacy_name || 'الصيدلية';
  document.getElementById('pharmacy-name').textContent = name;
  document.title = `${name} | نظام الإدارة`;
}

async function render() {
  let route = (location.hash.replace(/^#\/?/, '') || HOME).split('/')[0];
  if (!routes[route]) route = HOME;
  const page = routes[route];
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

async function boot() {
  try {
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
  tickClock();
  setInterval(tickClock, 60_000);
  window.addEventListener('hashchange', render);
  render().catch((err) => toast(err.message, 'error'));
}

boot();
