// المساعد الذكي: لوحة مؤشرات محسوبة من بيانات الصيدلية، ومعها اسأل المساعد والإرشاد حسب الحالة.
import { api } from '../api.js';
import { h, money, formatDate, setChildren } from '../ui.js';
import { AI_NOTE } from '../ai-tools.js';
import { openItemCard } from './item-card.js';
import { openMovements } from './item-tools.js';
import { chart } from '../chart.js';
import { session } from '../auth-ui.js';
import { commissionCard } from '../commission-ui.js';

const boxes = (n) => (Math.round(n * 100) / 100).toLocaleString('en');

export async function assistantPage(view) {
  const board = h('div', { class: 'dash' }, h('p', { class: 'muted' }, 'جارٍ تحميل المؤشرات…'));
  const aiState = h('span', { class: 'tag off' }, '');
  // فترة اختيارية للمؤشرات والرسم والأكثر مبيعاً.
  const range = { from: '', to: '' };
  let loads = 0;
  // أي تغيير في التاريخ يحدّث اللوحة فوراً. تاريخ واحد فقط يعني ذلك اليوم.
  const fromIn = h('input', { type: 'date', 'aria-label': 'من تاريخ', onchange: (e) => { range.from = e.target.value; load(); } });
  const toIn = h('input', { type: 'date', 'aria-label': 'إلى تاريخ', onchange: (e) => { range.to = e.target.value; load(); } });
  const period = () => {
    let from = range.from || range.to; let to = range.to || range.from;
    if (from && to && from > to) [from, to] = [to, from];
    return from ? { from, to } : null;
  };
  view.append(h('div', { class: 'page-head' }, h('h1', {}, 'المساعد الذكي'), aiState, h('div', { class: 'spacer' }),
    h('label', { class: 'rep-field' }, h('span', {}, 'من'), fromIn), h('label', { class: 'rep-field' }, h('span', {}, 'إلى'), toIn),
    h('button', { class: 'btn small primary', onclick: () => load() }, 'عرض الفترة'),
    h('button', { class: 'btn small', onclick: () => { range.from = ''; range.to = ''; fromIn.value = ''; toIn.value = ''; load(); } }, 'الافتراضي')), board);

  // كل المنتجات مرتبة بالأكثر مبيعاً في الفترة، مع كشف حركة كل مادة.
  async function openAllTop() {
    const out = h('div', { style: 'max-height:62vh;overflow:auto' }, h('p', { class: 'muted' }, 'جارٍ التحميل…'));
    const dialog = h('dialog', { class: 'ask', style: 'width:min(900px,97vw)' }, h('h3', {}, 'كل المنتجات حسب المبيعات'), out,
      h('div', { class: 'actions' }, h('button', { class: 'btn', type: 'button', onclick: () => dialog.close() }, 'إغلاق')));
    dialog.addEventListener('close', () => dialog.remove());
    document.body.append(dialog);
    dialog.showModal();
    try {
      const q = new URLSearchParams({ top: 2000, ...(period() || {}) });
      const d = await api.get(`/api/dashboard?${q}`);
      setChildren(out, h('p', { class: 'muted' }, `${d.top_items.length.toLocaleString('en')} مادة بيعت. اضغط عنوان أي عمود للترتيب، واكتب في خانة الفلترة للبحث.`),
        h('table', { class: 'mini' },
          h('thead', {}, h('tr', {}, h('th', {}, '#'), h('th', {}, 'المادة'), h('th', { class: 'end' }, 'الكمية (علبة)'), h('th', { class: 'end' }, 'قيمة المبيعات'), h('th', {}, ''))),
          h('tbody', {}, ...d.top_items.map((r, i) => h('tr', {}, h('td', { class: 'num' }, i + 1), h('td', {}, itemLink(r)), h('td', { class: 'end num' }, boxes(r.boxes)), h('td', { class: 'end num' }, r.total_fils === undefined ? '' : money(r.total_fils)),
            h('td', {}, h('button', { class: 'btn small', type: 'button', onclick: () => openMovements(r) }, 'الحركة')))))));
    } catch (err) {
      setChildren(out, h('p', { class: 'ai-error' }, err.message));
    }
  }

  const kpi = (label, value, sub, cls = '') => h('div', { class: `kpi ${cls}` }, h('small', {}, label), h('b', { class: 'num' }, value), sub ? h('span', {}, sub) : null);
  const itemLink = (row) => h('button', { class: 'link ltr', type: 'button', title: 'فتح بطاقة المادة', onclick: () => openItemCard(row.item_id || row.id, {}) }, row.name);

  // ---------- اسأل المساعد ----------
  const history = [];
  const thread = h('div', { class: 'chat-thread' });
  const input = h('textarea', { rows: 2, placeholder: 'مثال: كم ربح هذا الشهر؟ ما أكثر 10 مواد مبيعاً؟ ماذا أطلب من المورد؟' });
  const sendBtn = h('button', { class: 'btn primary', type: 'button', onclick: () => ask() }, 'اسأل');
  const bubble = (role, text) => h('div', { class: `chat-msg ${role}` }, text);
  async function ask(text = input.value.trim()) {
    if (!text) return input.focus();
    input.value = '';
    const wait = bubble('assistant wait', 'المساعد يراجع بيانات الصيدلية…');
    thread.append(bubble('user', text), wait);
    wait.scrollIntoView({ block: 'nearest' });
    sendBtn.disabled = true;
    try {
      const { answer } = await api.post('/api/ai/ask', { question: text, history });
      history.push({ role: 'user', text }, { role: 'assistant', text: answer });
      wait.replaceWith(bubble('assistant', answer));
    } catch (err) {
      wait.replaceWith(bubble('assistant error', err.message));
    }
    sendBtn.disabled = false;
  }
  input.addEventListener('keydown', (e) => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); ask(); } });
  const quick = ['لخّص لي أداء الصيدلية هذا الشهر', 'ما المواد القريبة الانتهاء وكيف أصرّفها؟', 'ما النواقص التي يجب طلبها؟', 'قارن مبيعات هذا الأسبوع بالأسبوع الماضي'];

  // ---------- الإرشاد حسب الحالة ----------
  const caseInput = h('textarea', { rows: 2, placeholder: 'مثال: شابة عمرها 20 سنة، حب شباب خفيف وبشرة دهنية، لا تستعمل أي علاج.' });
  const caseOut = h('div', { class: 'ai-body' });
  const caseBtn = h('button', { class: 'btn primary', type: 'button', onclick: counsel }, 'إرشاد');
  const sec = (title, rows, cls = '') => (rows?.length ? h('section', { class: `ai-sec ${cls}` }, h('h4', {}, title), h('ul', {}, ...rows.map((r) => h('li', {}, r)))) : null);
  async function counsel() {
    const question = caseInput.value.trim();
    if (!question) return caseInput.focus();
    caseBtn.disabled = true;
    setChildren(caseOut, h('p', { class: 'ai-wait' }, 'المساعد يحضّر الإرشاد…'));
    try {
      const r = await api.post('/api/ai/counsel', { question });
      setChildren(caseOut,
        r.assessment ? h('p', { class: 'ai-summary ok' }, r.assessment) : null,
        sec('اسأل الزبون', r.ask), sec('النصائح', r.advice), sec('حوّل إلى الطبيب إذا', r.red_flags, 'warn'),
        r.ingredients.length ? h('section', { class: 'ai-sec' }, h('h4', {}, 'اقتراحات ومتوفرها في الصيدلية'),
          ...r.ingredients.map((g) => h('div', { class: 'ai-suggest' },
            h('div', {}, h('b', { class: 'ltr' }, g.name), ' ', h('span', { class: 'muted' }, g.why || '')),
            g.available.length
              ? h('div', { class: 'ai-stock' }, ...g.available.map((a) => h('span', { class: 'ai-chip' }, itemLink(a), h('span', {}, ` السعر ${money(a.sale_fils)}، الرصيد ${boxes(a.boxes)}`))))
              : h('span', { class: 'tag off' }, 'غير متوفر في المخزون')))) : null,
        h('p', { class: 'ai-note' }, AI_NOTE));
    } catch (err) {
      setChildren(caseOut, h('p', { class: 'ai-error' }, err.message));
    }
    caseBtn.disabled = false;
  }

  async function load() {
    let d;
    const p = period();
    const turn = ++loads;
    board.style.opacity = '0.5';
    try {
      d = await api.get(p ? `/api/dashboard?from=${p.from}&to=${p.to}` : '/api/dashboard');
    } catch (err) {
      board.style.opacity = '';
      return setChildren(board, h('p', { class: 'ai-error' }, err.message));
    }
    board.style.opacity = '';
    if (turn !== loads) return;
    // للمدير: مبيعات كل وردية لكل يوم (الصباحية 7 ص - 4 م، المسائية 4 م - 1 بعد منتصف الليل).
    const shiftCard = h('section', { class: 'card', hidden: true });
    const isAdmin = session.user?.role === 'admin' || !session.has_users;
    if (isAdmin) {
      const q = p || (() => { const t = new Date(); const f = new Date(t.getTime() - 13 * 86400000); const iso = (x) => `${x.getFullYear()}-${String(x.getMonth() + 1).padStart(2, '0')}-${String(x.getDate()).padStart(2, '0')}`; return { from: iso(f), to: iso(t) }; })();
      api.get(`/api/reports-x/shifts?from=${q.from}&to=${q.to}`).then((r) => {
        if (turn !== loads) return;
        const jod = (n) => n.toLocaleString('en', { minimumFractionDigits: 3, maximumFractionDigits: 3 });
        const tot = r.totals;
        const all = tot.morning_fils + tot.evening_fils + tot.unknown_fils;
        const share = (v) => (all ? ` (${((v * 100) / all).toFixed(0)}%)` : '');
        shiftCard.hidden = false;
        setChildren(shiftCard, h('h3', {}, `مبيعات كل وردية لكل يوم: ${formatDate(r.from)} - ${formatDate(r.to)}`),
          h('p', { class: 'muted' }, `الصباحية (7 ص - 4 م): ${money(tot.morning_fils)}${share(tot.morning_fils)} في ${tot.morning_count.toLocaleString('en')} فاتورة · المسائية (4 م - 1 ص): ${money(tot.evening_fils)}${share(tot.evening_fils)} في ${tot.evening_count.toLocaleString('en')} فاتورة`),
          chart({ labels: r.days.map((x) => `${x.date.slice(8)}-${x.date.slice(5, 7)}`), series: [
            { name: 'الوردية الصباحية (دينار)', type: 'bar', values: r.days.map((x) => x.morning_fils / 1000), format: jod },
            { name: 'الوردية المسائية (دينار)', type: 'bar', values: r.days.map((x) => x.evening_fils / 1000), format: jod },
            ...(tot.unknown_fils ? [{ name: 'بلا وقت مسجَّل (دينار)', type: 'bar', values: r.days.map((x) => x.unknown_fils / 1000), format: jod }] : [])] }),
          ...(r.users.length ? [h('table', { class: 'mini', style: 'margin-top:8px' }, h('thead', {}, h('tr', {}, h('th', {}, 'المستخدم'), h('th', {}, 'الصباحية'), h('th', {}, 'المسائية'), h('th', {}, 'الفواتير'))),
            h('tbody', {}, ...r.users.slice(0, 12).map((u) => h('tr', {}, h('td', {}, u.user_name), h('td', { class: 'num' }, money(u.morning_fils)), h('td', { class: 'num' }, money(u.evening_fils)), h('td', { class: 'num' }, u.count.toLocaleString('en'))))))] : []));
      }).catch(() => {});
    }
    aiState.className = `tag ${d.ai_enabled ? 'ok' : 'warn'}`;
    aiState.textContent = d.ai_enabled ? 'الذكاء الاصطناعي مفعّل' : 'الذكاء الاصطناعي غير مفعّل';
    const table = (rows, cols, empty) => (rows.length
      ? h('table', { class: 'mini' }, h('tbody', {}, ...rows.map((r) => h('tr', {}, ...cols.map((c) => h('td', { class: c.cls || '' }, c.cell(r)))))))
      : h('p', { class: 'muted' }, empty));
    const daysTag = (n) => h('span', { class: `tag ${n <= 30 ? 'bad' : n <= 60 ? 'warn' : 'info'}` }, `${n} يوم`);
    // الربح بصيغتيه: بدون ضريبة (المبيعات قبل الضريبة − الكلفة) ومع الضريبة (المبيعات شاملة الضريبة − الكلفة).
    const profitKpis = (label, x, cls = '') => (x && x.profit_fils !== undefined ? [
      kpi(`ربح ${label} بدون ضريبة`, money(x.profit_fils), x.net_fils ? `${((x.profit_fils * 100) / x.net_fils).toFixed(1)}% من المبيعات قبل الضريبة` : 'المبيعات قبل الضريبة − الكلفة', cls),
      kpi(`ربح ${label} مع الضريبة`, money(x.profit_with_tax_fils), x.total_fils ? `${((x.profit_with_tax_fils * 100) / x.total_fils).toFixed(1)}% من المبيعات شاملة الضريبة` : 'المبيعات شاملة الضريبة − الكلفة', cls)] : []);
    const METHOD = { cash: 'نقدي', card: 'بطاقة / فيزا', cliq: 'كليك', credit: 'ذمم', insurance: 'تأمين', wallet: 'محفظة', bank: 'تحويل بنكي', cheque: 'شيك' };
    const todayMethods = d.today?.methods?.length
      ? h('section', { class: 'card', style: 'padding:10px 14px' }, h('div', { style: 'display:flex;gap:8px 22px;flex-wrap:wrap;align-items:center' },
        h('b', {}, 'مبيعات اليوم حسب طريقة الدفع'),
        ...d.today.methods.map((m) => h('span', {}, `${METHOD[m.method] || m.method} `, h('b', { class: 'num' }, money(m.amount_fils)))),
        h('span', { class: 'muted' }, `المجموع ${money(d.today.methods.reduce((n, m) => n + m.amount_fils, 0))}`)))
      : null;
    setChildren(board,
      h('div', { class: 'kpis' },
        d.period ? kpi('مبيعات الفترة', money(d.period.total_fils), `${d.period.invoices} فاتورة`, 'info') : null,
        ...profitKpis('الفترة', d.period, 'info'),
        d.today ? kpi('مبيعات اليوم', money(d.today.total_fils), `${d.today.invoices} فاتورة · يوم العمل من 7 صباحاً`) : null,
        ...profitKpis('اليوم', d.today),
        d.month ? kpi('مبيعات الشهر', money(d.month.total_fils), `${d.month.invoices} فاتورة`) : null,
        ...profitKpis('الشهر', d.month),
        d.stock.cost_fils !== undefined ? kpi('قيمة المخزون بالكلفة', money(d.stock.cost_fils), `${d.stock.items} مادة`) : kpi('مواد لها رصيد', d.stock.items.toLocaleString('en'), 'مادة'),
        kpi('قريب الانتهاء (90 يوماً)', d.near_expiry_total.cost_fils === undefined ? d.near_expiry_total.lots.toLocaleString('en') : money(d.near_expiry_total.cost_fils), `${d.near_expiry_total.lots} تشغيلة`, d.near_expiry_total.lots ? 'warn' : ''),
        kpi('منتهٍ وله رصيد', d.expired_total.cost_fils === undefined ? d.expired_total.lots.toLocaleString('en') : money(d.expired_total.cost_fils), `${d.expired_total.lots} تشغيلة`, d.expired_total.lots ? 'bad' : '')),
      todayMethods,
      h('div', { class: 'dash-grid' },
        !d.can || d.can.all_shifts ?         h('section', { class: 'card' }, h('h3', {}, d.period ? `المبيعات من ${formatDate(d.from)} إلى ${formatDate(d.to)}` : 'المبيعات في آخر 14 يوماً'),
          chart({ labels: d.days.map((x) => `${x.date.slice(8)}-${x.date.slice(5, 7)}`), series: [
            { name: 'المبيعات (دينار)', type: 'bar', values: d.days.map((x) => x.total_fils / 1000), format: (n) => n.toLocaleString('en', { minimumFractionDigits: 3, maximumFractionDigits: 3 }) },
            { name: 'عدد الفواتير', type: 'line', axis: 'right', values: d.days.map((x) => x.invoices), format: (n) => n.toLocaleString('en') }] })) : null,
        shiftCard,
        isAdmin && !window.__DEMO__ ? commissionCard(p, { onChange: load }) : null,
        h('section', { class: 'card' }, h('h3', {}, d.period ? 'الأكثر مبيعاً في الفترة' : 'الأكثر مبيعاً في 30 يوماً'),
          table(d.top_items, [{ cell: itemLink }, { cls: 'num', cell: (r) => boxes(r.boxes) }, { cls: 'num', cell: (r) => (r.total_fils === undefined ? '' : money(r.total_fils)) },
            { cell: (r) => h('button', { class: 'btn small', type: 'button', title: 'كشف حركة المادة', onclick: () => openMovements(r) }, 'الحركة') }], 'لا مبيعات بعد.'),
          h('button', { class: 'btn small', type: 'button', style: 'margin-top:8px', onclick: openAllTop }, 'عرض كل المنتجات مرتبة بالمبيعات')),
        h('section', { class: 'card' }, h('h3', {}, 'بِعها أولاً: قريبة الانتهاء'),
          h('p', { class: 'muted' }, 'مرتبة بالأقرب انتهاءً. اعرضها على الزبون أولاً أو أعدها إلى المورد.'),
          table(d.near_expiry, [{ cell: itemLink }, { cls: 'num', cell: (r) => formatDate(r.expiry) }, { cell: (r) => daysTag(r.days_left) }, { cls: 'num', cell: (r) => boxes(r.boxes) }, { cls: 'num', cell: (r) => (r.cost_value_fils === undefined ? '' : money(r.cost_value_fils)) }], 'لا مواد تنتهي خلال 90 يوماً.')),
        h('section', { class: 'card' }, h('h3', {}, 'نواقص: بيعت ورصيدها صفر'),
          table(d.shortages, [{ cell: itemLink }, { cls: 'num', cell: (r) => `بيع ${boxes(r.sold_boxes)}` }], 'لا نواقص من المواد المتحركة.'),
          d.expired.length ? h('h3', { style: 'margin-top:14px' }, 'منتهية ولها رصيد') : null,
          d.expired.length ? table(d.expired, [{ cell: itemLink }, { cls: 'num', cell: (r) => formatDate(r.expiry) }, { cls: 'num', cell: (r) => boxes(r.boxes) }], '') : null)),
      h('div', { class: 'dash-grid' },
        h('section', { class: 'card' }, h('h3', {}, 'اسأل المساعد'),
          h('p', { class: 'muted' }, 'حسابات وتقارير من بيانات الصيدلية، وأسئلة دوائية عامة.'),
          h('div', { class: 'chat-quick' }, ...quick.map((q) => h('button', { class: 'btn small', type: 'button', onclick: () => ask(q) }, q))),
          thread, h('div', { class: 'chat-box' }, input, sendBtn)),
        h('section', { class: 'card' }, h('h3', {}, 'إرشاد حسب الحالة'),
          h('p', { class: 'muted' }, 'صِف حالة الزبون (بشرة، عرض بسيط…) بلا اسمه. المساعد يقترح الأسئلة والنصائح والمتوفر في الصيدلية.'),
          h('div', { class: 'chat-box' }, caseInput, caseBtn), caseOut)),
      d.ai_enabled ? null : h('p', { class: 'ai-note' }, window.__DEMO__
        ? 'المؤشرات أعلاه تعمل هنا. خصائص الذكاء الاصطناعي (الأسئلة، الإرشاد، التعارض، قراءة الفاتورة) تعمل في البرنامج الفعلي بعد إضافة المفتاح.'
        : 'لتفعيل الذكاء الاصطناعي أضف المفتاح GEMINI_API_KEY في Secrets ثم أعد تشغيل البرنامج. المؤشرات أعلاه تعمل بدونه.'));
  }
  await load();
  // اللوحة تتحدّث وحدها: كل 15 ثانية وعند العودة إلى النافذة وفور أي حفظ، حتى يظهر أثر البيع وتعديل التواريخ والمخزون دون إعادة فتح الشاشة.
  // لا تحديث أثناء الكتابة في خانة أو مع نافذة مفتوحة حتى لا يُقاطَع المستخدم.
  const busy = () => document.querySelector('dialog[open]') || (document.activeElement && board.contains(document.activeElement) && /^(INPUT|TEXTAREA|SELECT)$/.test(document.activeElement.tagName));
  const refresh = () => { if (!board.isConnected) return stop(); if (!document.hidden && !busy()) load(); };
  const timer = setInterval(refresh, 15_000);
  // أي حفظ في أي شاشة أو نافذة أخرى من البرنامج (بيع، شراء، تعديل مادة) يحدّث اللوحة فوراً.
  let pending = null;
  const onData = () => { clearTimeout(pending); pending = setTimeout(refresh, 400); };
  window.addEventListener('pharmacy-data', onData);
  let channel = null;
  try { channel = new BroadcastChannel('pharmacy-data'); channel.onmessage = onData; } catch { /* متصفح بلا قنوات */ }
  const onShow = () => { if (!document.hidden) refresh(); };
  function stop() { clearInterval(timer); clearTimeout(pending); window.removeEventListener('pharmacy-data', onData); channel?.close(); document.removeEventListener('visibilitychange', onShow); window.removeEventListener('focus', onShow); }
  document.addEventListener('visibilitychange', onShow);
  window.addEventListener('focus', onShow);
}
