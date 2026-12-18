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
import { einvoicePage } from './pages/einvoice.js';
import { icon, autoIcons, NAV_ICONS } from './icons.js';
import { session, can, loadSession, loginScreen, setupScreen } from './auth-ui.js';
import { enableTableTools } from './table-tools.js';
import { initOffline, offlineState, queueList, retryEntry, discardEntry, syncNow, localCopy } from './offline.js';
import { printDocument } from './print.js';
import { money, formatDate, formatDateTime, confirmDialog } from './ui.js';
import { installDayFirstDates } from './date-input.js';

// الصلاحية المطلوبة لكل شاشة.
const ROUTE_PERM = { assistant: 'ai', sales: 'sales', purchases: 'purchases', returns: 'returns', cash: 'cash', accounts: 'cash', insurance: 'insurance', accounting: 'accounting', stocktake: 'stocktake', reports: 'reports' };
import { openHelp } from './help.js';
import { openQuickSearch } from './insights-ui.js';
import { api } from './api.js';
import { notifications, onNotification } from './ui.js';

const routes = { assistant: assistantPage, sales: salesPage, purchases: purchasesPage, returns: vouchersPage, invoices: invoicesPage, items: itemsPage, definitions: definitionsPage, reports: reportsPage, stocktake: stocktakePage, cash: cashPage, accounts: accountsPage, insurance: insurancePage, accounting: accountingPage, einvoice: einvoicePage };
const HOME = 'sales';
// شاشة الفوترة (الترحيل بالجملة) للمدير فقط.
const isAdmin = () => !session.has_users || session.user?.role === 'admin';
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
  document.getElementById('topbar-name').textContent = name;
  const logo = document.getElementById('pharmacy-logo');
  logo.hidden = !lookups.settings.pharmacy_logo;
  if (lookups.settings.pharmacy_logo) logo.src = lookups.settings.pharmacy_logo;
  document.getElementById('brand-mark').style.display = lookups.settings.pharmacy_logo ? 'none' : '';
  document.title = `${name} | نظام الإدارة`;
}

async function render() {
  let route = (location.hash.replace(/^#\/?/, '') || HOME).split('/')[0];
  const allowed = (r) => (r === 'einvoice' ? isAdmin() : r === 'definitions' ? can('definitions') || can('users') : can(ROUTE_PERM[r]));
  if (!routes[route] || !allowed(route)) route = ['sales', ...Object.keys(routes)].find((r) => allowed(r) && r !== 'definitions') || 'items';
  const page = routes[route];
  currentRoute = route;
  refreshAlerts();
  document.querySelectorAll('.nav a').forEach((a) => a.classList.toggle('active', a.dataset.route === route));
  if (cleanup) cleanup();
  view.replaceChildren();
  try {
    cleanup = (await page(view, { onLookupsChanged: showPharmacyName })) || null;
  } catch (err) {
    // شاشة تعذّر فتحها (غالباً بلا اتصال): رسالة واضحة بدل صفحة فارغة.
    cleanup = null;
    setChildren(view, h('div', { class: 'empty' }, h('h2', {}, offlineState.online ? 'تعذّر فتح الشاشة' : 'هذه الشاشة تحتاج اتصالاً'), h('p', {}, err.message),
      h('div', { style: 'display:flex;gap:8px;justify-content:center;margin-top:10px' },
        h('button', { class: 'btn primary', onclick: render }, 'إعادة المحاولة'), h('a', { class: 'btn', href: '#sales' }, 'الذهاب إلى البيع'))));
  }
}

function tickClock() {
  const now = new Date();
  const p2 = (n) => String(n).padStart(2, '0');
  document.getElementById('clock').textContent = `${now.toLocaleDateString('ar-JO', { weekday: 'long' })}، ${p2(now.getDate())}-${p2(now.getMonth() + 1)}-${now.getFullYear()}`;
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

// ---------- القائمة على الجوال ----------
const side = document.querySelector('.side');
const scrim = document.getElementById('side-scrim');
const menuBtn = document.getElementById('menu-btn');
function setMenu(open) {
  side.classList.toggle('open', open);
  scrim.hidden = !open;
  menuBtn.setAttribute('aria-expanded', String(open));
}
menuBtn.addEventListener('click', () => setMenu(!side.classList.contains('open')));
scrim.addEventListener('click', () => setMenu(false));
side.addEventListener('click', (e) => { if (e.target.closest('a, .side-btn')) setMenu(false); });

// ---------- حالة الاتصال وقائمة الفواتير بانتظار الترحيل ----------
function drawNet() {
  const btn = document.getElementById('sync-btn');
  const pill = document.getElementById('net-pill-top');
  const waiting = offlineState.pending + offlineState.failed;
  const label = !offlineState.online ? `بلا اتصال${waiting ? ` · ${waiting} بانتظار الترحيل` : ''}` : offlineState.failed ? `${offlineState.failed} فاتورة تعذّر ترحيلها` : offlineState.pending ? `${offlineState.pending} بانتظار الترحيل` : '';
  // الزر ظاهر دائماً: منه النسخة المحلية وقائمة الانتظار. عند الاتصال بلا منتظر يظهر «متصل».
  btn.hidden = false;
  pill.hidden = !label;
  btn.className = `side-btn net ${!label ? 'ok' : !offlineState.online ? 'off' : offlineState.failed ? 'bad' : 'wait'}`;
  pill.className = `net-pill ${!offlineState.online ? 'off' : offlineState.failed ? 'bad' : 'wait'}`;
  btn.textContent = label || 'متصل · النسخة المحلية';
  pill.textContent = !offlineState.online ? 'بلا اتصال' : label;
}
async function openQueue() {
  const box = h('div', { class: 'ai-body' });
  const dialog = h('dialog', { class: 'ask ai-dialog', style: 'width:min(720px,96vw)' }, h('h3', {}, 'العمل بلا اتصال والنسخة المحلية'), box,
    h('div', { class: 'actions' },
      h('button', { class: 'btn primary', type: 'button', onclick: async () => { const r = await syncNow(); toast(r.sent ? `رُحّلت ${r.sent} فاتورة.` : 'لا شيء رُحّل. تحقق من الاتصال.', r.sent ? 'success' : 'info'); draw(); } }, 'ترحيل الآن'),
      h('button', { class: 'btn', type: 'button', title: 'ملف فيه سجل الفواتير المحفوظة من هذا الجهاز والمنتظرة ونسخة المواد', onclick: async () => {
        const copy = await localCopy();
        const a = h('a', { href: URL.createObjectURL(new Blob([JSON.stringify(copy, null, 1)], { type: 'application/json' })), download: `نسخة-محلية-${new Date().toISOString().slice(0, 10)}.json` });
        document.body.append(a); a.click(); a.remove();
        toast(`نُزّلت النسخة المحلية: ${copy.sales_journal.length} فاتورة في السجل و${copy.pending_queue.length} منتظرة.`);
      } }, 'تنزيل نسخة محلية'),
      h('button', { class: 'btn', type: 'button', onclick: () => dialog.close() }, 'إغلاق')));
  const draw = async () => {
    const queue = await queueList();
    setChildren(box,
      h('p', { class: 'muted' }, offlineState.online ? 'تُرحَّل الفواتير تلقائياً وتأخذ رقمها التسلسلي عند الترحيل.' : 'أنت بلا اتصال. تبقى الفواتير محفوظة على هذا الجهاز وتُرحَّل تلقائياً عند عودة الإنترنت. لا تمسح بيانات المتصفح قبل ذلك.'),
      queue.length ? h('table', { class: 'mini' }, h('tbody', {}, ...queue.map((q) => h('tr', {},
        h('td', { class: 'num' }, q.doc.number), h('td', { class: 'num' }, formatDate(q.doc.doc_date)), h('td', { class: 'num' }, money(q.doc.total_fils)),
        h('td', {}, q.status === 'failed' ? h('span', { class: 'tag bad' }, 'تعذّر الترحيل') : h('span', { class: 'tag info' }, 'بانتظار الترحيل'), q.error ? h('div', { class: 'neg', style: 'font-weight:400' }, q.error) : null),
        h('td', {}, h('div', { style: 'display:flex;gap:4px;flex-wrap:wrap' },
          h('button', { class: 'btn small', type: 'button', onclick: () => printDocument(q.doc, 'thermal') }, 'طباعة'),
          q.status === 'failed' ? h('button', { class: 'btn small', type: 'button', onclick: async () => { await retryEntry(q.offline_id); draw(); } }, 'إعادة المحاولة') : null,
          h('button', { class: 'btn small', type: 'button', onclick: async () => {
            if (!(await confirmDialog({ title: `حذف ${q.doc.number}`, message: 'تُحذف الفاتورة من هذا الجهاز ولا تُرحَّل. استخدمه فقط إن أُلغي البيع فعلاً.', confirmLabel: 'حذف الفاتورة', danger: true }))) return;
            await discardEntry(q.offline_id);
            draw();
          } }, 'حذف'))))))) : h('p', {}, 'لا فواتير بانتظار الترحيل.'));
  };
  dialog.addEventListener('close', () => dialog.remove());
  document.body.append(dialog);
  dialog.showModal();
  draw();
}
async function openMirrorPending() {
  const box = h('div', {});
  const dialog = h('dialog', { class: 'ask', style: 'width:min(760px,96vw)' }, h('h3', {}, 'طلبات بانتظار التنفيذ في الصيدلية'),
    h('p', { class: 'muted' }, 'ما أدخلته هنا من قيود وسندات يُنفَّذ على جهاز الصيدلية عند المزامنة القادمة، ثم يظهر في الشاشات ويختفي من هذه القائمة.'), box,
    h('div', { class: 'actions' }, h('button', { class: 'btn', type: 'button', onclick: () => dialog.close() }, 'إغلاق')));
  const draw = async () => {
    const rows = await api.get('/api/mirror/pending');
    const what = (p) => (p.includes('/cash/vouchers') ? 'سند قبض أو صرف' : p.includes('/journal') ? 'قيد يومية' : p.includes('/cheques') ? 'شيك' : p.includes('/opening') ? 'رصيد افتتاحي' : p.includes('/categories') ? 'تصنيف مصروف' : 'حساب');
    setChildren(box, rows.length ? h('table', { class: 'mini', 'data-plain': '' }, h('tbody', {}, ...rows.map((r) => h('tr', {},
      h('td', {}, `${r.method === 'DELETE' ? 'حذف ' : r.method === 'PUT' ? 'تعديل ' : ''}${what(r.path)}`), h('td', {}, r.user_name || ''), h('td', { class: 'num' }, r.at),
      h('td', {}, r.status === 'failed' ? h('span', { class: 'tag bad' }, 'رُفض في الصيدلية') : h('span', { class: 'tag info' }, 'بانتظار المزامنة'), r.error ? h('div', { class: 'muted' }, r.error) : null),
      h('td', {}, h('button', { class: 'btn small', type: 'button', onclick: async () => { await api.del(`/api/mirror/pending/${r.id}`); draw(); } }, 'حذف الطلب')))))) : h('p', {}, 'لا طلبات منتظرة.'));
  };
  dialog.addEventListener('close', () => dialog.remove());
  document.body.append(dialog);
  dialog.showModal();
  draw();
}
window.addEventListener('offline-change', drawNet);
window.addEventListener('offline-synced', (e) => toast(`عاد الاتصال: رُحّلت ${e.detail.sent} فاتورة بيعت بلا اتصال.`));
document.getElementById('sync-btn').addEventListener('click', openQueue);

async function boot() {
  try {
    await loadSession();
    if (session.setup_required) return setupScreen();
    if (session.version) document.getElementById('clock')?.after(h('div', { class: 'side-foot', style: 'opacity:.7;font-size:11px', title: 'رقم إصدار البرنامج' }, `الإصدار ${session.version}`));
    if (session.mirror) {
      // نسخة المتابعة على الخادم: وقت آخر تحديث من الصيدلية، وما ينتظر التنفيذ هناك.
      const when = session.sync_last_at ? formatDateTime(`${session.sync_last_at.replace(' ', 'T')}Z`) : 'لم يصل بعد';
      const pendingBtn = h('button', { class: 'btn small', type: 'button', onclick: openMirrorPending }, `طلبات بانتظار الصيدلية: ${session.pending || 0}`);
      window.addEventListener('mirror-queued', async () => { try { pendingBtn.textContent = `طلبات بانتظار الصيدلية: ${(await api.get('/api/mirror/pending')).length}`; } catch { /* يبقى العدد السابق */ } });
      if (isAdmin()) {
        window.__mirrorWarn = () => confirmDialog({
          title: 'تنبيه: أنت على نسخة الويب',
          message: 'هذه العملية لا تُنفَّذ هنا مباشرة: تُسجَّل طلباً ويُنفّذها جهاز الصيدلية عند المزامنة القادمة، ثم تظهر نتيجتها هنا. قد تُرفض هناك إذا تغيّر الرصيد أو البيانات في الأثناء، وتجد الطلب وسبب رفضه في «طلبات بانتظار الصيدلية». البيع المباشر للزبون يبقى من جهاز الصيدلية أفضل. هل تتابع؟',
          confirmLabel: 'متابعة',
        });
      }
      document.body.prepend(h('div', { class: 'mirror-bar' }, h('b', {}, 'نسخة المتابعة'), h('span', {}, `آخر تحديث من الصيدلية: ${when}`),
        h('span', { class: 'muted-light' }, 'للمشاهدة والتقارير وإدخال القيود والسندات. للمدير كل العمليات، وتُنفَّذ في جهاز الصيدلية عند المزامنة.'), pendingBtn));
    }
    if (session.ephemeral_storage) {
      document.body.prepend(h('div', { style: 'background:#b42318;color:#fff;padding:10px 14px;font-weight:700;text-align:center' },
        'تحذير: هذه نسخة منشورة على Replit وبياناتها تُمسح مع كل نشر جديد. لا تُدخل بيانات حقيقية هنا قبل نقل قاعدة البيانات إلى تخزين دائم.'));
    }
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
  document.querySelectorAll('.nav a').forEach((a) => { a.hidden = !can(ROUTE_PERM[a.dataset.route]) || (a.dataset.route === 'definitions' && !can('definitions') && !can('users')) || (a.dataset.route === 'einvoice' && !isAdmin()); });
  document.body.classList.toggle('no-cost', !can('see_cost'));
  if (session.user) {
    document.querySelector('.side-tools').append(h('button', { class: 'side-btn', type: 'button', title: 'تسجيل الخروج', onclick: async () => { await api.post('/api/logout'); location.reload(); } },
      icon('undo'), `خروج (${session.user.name})`));
  }
  tickClock();
  setInterval(tickClock, 60_000);
  if (!window.__DEMO__) drawNet();
  enableTableTools();
  window.addEventListener('hashchange', render);
  document.getElementById('help-btn').addEventListener('click', () => openHelp(currentRoute));
  document.getElementById('search-btn')?.addEventListener('click', () => openQuickSearch({ onItem: currentRoute === 'sales' ? window.__salesAddFromSearch || null : null }));
  document.getElementById('alerts-btn').addEventListener('click', openAlerts);
  document.addEventListener('keydown', (e) => {
    if (e.key !== 'F1') return;
    e.preventDefault();
    if (document.querySelector('dialog[open]')) return;
    // F1: البحث السريع عن مادة أو فاتورة من أي شاشة. في شاشة البيع تُضاف المادة المختارة إلى الفاتورة. Shift+F1: التعليمات.
    if (e.shiftKey) return openHelp(currentRoute);
    if (window.__DEMO__) return openHelp(currentRoute);
    openQuickSearch({ onItem: currentRoute === 'sales' ? window.__salesAddFromSearch || null : null });
  });
  // بعد كل عملية ناجحة تتغير أرصدة وتواريخ، فتُحدَّث التنبيهات.
  onNotification(() => { if (notifications[0]?.kind === 'success') refreshAlerts(); });
  render().catch((err) => toast(err.message, 'error')).finally(() => {
    // Load the visible screen before fetching the larger offline catalogue.
    if (!window.__DEMO__) initOffline();
  });
}

// كل حقول التاريخ في البرنامج: يوم-شهر-سنة.
installDayFirstDates();
boot();
