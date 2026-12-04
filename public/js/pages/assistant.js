// المساعد الذكي: لوحة مؤشرات محسوبة من بيانات الصيدلية، ومعها اسأل المساعد والإرشاد حسب الحالة.
import { api } from '../api.js';
import { h, money, formatDate, setChildren } from '../ui.js';
import { AI_NOTE } from '../ai-tools.js';
import { openItemCard } from './item-card.js';

const boxes = (n) => (Math.round(n * 100) / 100).toLocaleString('en');

export async function assistantPage(view) {
  const board = h('div', { class: 'dash' }, h('p', { class: 'muted' }, 'جارٍ تحميل المؤشرات…'));
  const aiState = h('span', { class: 'tag off' }, '');
  view.append(h('div', { class: 'page-head' }, h('h1', {}, 'المساعد الذكي'), aiState, h('div', { class: 'spacer' }),
    h('button', { class: 'btn small', onclick: load }, 'تحديث')), board);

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
    try {
      d = await api.get('/api/dashboard');
    } catch (err) {
      return setChildren(board, h('p', { class: 'ai-error' }, err.message));
    }
    aiState.className = `tag ${d.ai_enabled ? 'ok' : 'warn'}`;
    aiState.textContent = d.ai_enabled ? 'الذكاء الاصطناعي مفعّل' : 'الذكاء الاصطناعي غير مفعّل';
    const max = Math.max(1, ...d.days.map((x) => x.total_fils));
    const table = (rows, cols, empty) => (rows.length
      ? h('table', { class: 'mini' }, h('tbody', {}, ...rows.map((r) => h('tr', {}, ...cols.map((c) => h('td', { class: c.cls || '' }, c.cell(r)))))))
      : h('p', { class: 'muted' }, empty));
    const daysTag = (n) => h('span', { class: `tag ${n <= 30 ? 'bad' : n <= 60 ? 'warn' : 'info'}` }, `${n} يوم`);
    setChildren(board,
      h('div', { class: 'kpis' },
        kpi('مبيعات اليوم', money(d.today.total_fils), `${d.today.invoices} فاتورة`),
        kpi('ربح اليوم', money(d.today.profit_fils), 'بعد الضريبة والكلفة'),
        kpi('مبيعات الشهر', money(d.month.total_fils), `${d.month.invoices} فاتورة`),
        kpi('ربح الشهر', money(d.month.profit_fils), d.month.total_fils ? `${Math.round((d.month.profit_fils / Math.max(1, d.month.total_fils - d.month.tax_fils)) * 100)}% من الصافي` : ''),
        kpi('قيمة المخزون بالكلفة', money(d.stock.cost_fils), `${d.stock.items} مادة`),
        kpi('قريب الانتهاء (90 يوماً)', money(d.near_expiry_total.cost_fils), `${d.near_expiry_total.lots} تشغيلة`, d.near_expiry_total.lots ? 'warn' : ''),
        kpi('منتهٍ وله رصيد', money(d.expired_total.cost_fils), `${d.expired_total.lots} تشغيلة`, d.expired_total.lots ? 'bad' : '')),
      h('div', { class: 'dash-grid' },
        h('section', { class: 'card' }, h('h3', {}, 'المبيعات في آخر 14 يوماً'),
          d.days.length
            ? h('div', { class: 'bars', role: 'img', 'aria-label': 'مبيعات آخر 14 يوماً' }, ...d.days.map((x) => h('div', { class: 'bar', title: `${formatDate(x.date)}: ${money(x.total_fils)} (${x.invoices} فاتورة)` },
                h('i', { style: `height:${Math.max(3, Math.round((x.total_fils / max) * 100))}%` }), h('span', { class: 'num' }, x.date.slice(8)))))
            : h('p', { class: 'muted' }, 'لا مبيعات في هذه الفترة بعد.')),
        h('section', { class: 'card' }, h('h3', {}, 'الأكثر مبيعاً في 30 يوماً'),
          table(d.top_items, [{ cell: itemLink }, { cls: 'num', cell: (r) => boxes(r.boxes) }, { cls: 'num', cell: (r) => money(r.total_fils) }], 'لا مبيعات بعد.')),
        h('section', { class: 'card' }, h('h3', {}, 'بِعها أولاً: قريبة الانتهاء'),
          h('p', { class: 'muted' }, 'مرتبة بالأقرب انتهاءً. اعرضها على الزبون أولاً أو أعدها إلى المورد.'),
          table(d.near_expiry, [{ cell: itemLink }, { cls: 'num', cell: (r) => formatDate(r.expiry) }, { cell: (r) => daysTag(r.days_left) }, { cls: 'num', cell: (r) => boxes(r.boxes) }, { cls: 'num', cell: (r) => money(r.cost_value_fils) }], 'لا مواد تنتهي خلال 90 يوماً.')),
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
        : 'لتفعيل الذكاء الاصطناعي أضف المفتاح ANTHROPIC_API_KEY في Secrets ثم أعد تشغيل البرنامج. المؤشرات أعلاه تعمل بدونه.'));
  }
  await load();
}
