// شاشة الفوترة: ترحيل فواتير المبيعات إلى نظام الفوترة الوطني بالجملة حسب التاريخ وطريقة الدفع والحساب (للمدير).
import { api } from '../api.js';
import { h, money, formatDate, formatDateTime, toast, setChildren, confirmDialog } from '../ui.js';
import { session } from '../auth-ui.js';
import { openDocument } from './documents.js';
import { printDocument, printSheet } from '../print.js';

const METHODS = [['cash', 'نقدي'], ['card', 'بطاقة / فيزا'], ['cliq', 'كليك'], ['wallet', 'محفظة'], ['insurance', 'تأمين'], ['credit', 'ذمم']];
const LABEL = Object.fromEntries(METHODS);
const today = () => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };

export async function einvoicePage(view) {
  if (window.__DEMO__) {
    view.append(h('div', { class: 'page-head' }, h('h1', {}, 'الفوترة')),
      h('div', { class: 'card' }, h('h3', {}, 'هذه الشاشة في البرنامج الفعلي'), h('p', {}, 'ترحيل فواتير المبيعات إلى نظام الفوترة الوطني بالجملة يعمل من جهاز الصيدلية، وليس في النسخة التجريبية.')));
    return;
  }
  const from = h('input', { type: 'date', value: today(), 'aria-label': 'من تاريخ' });
  const to = h('input', { type: 'date', value: today(), 'aria-label': 'إلى تاريخ' });
  // الذمم مستثناة افتراضياً.
  const chosen = new Set(METHODS.map(([k]) => k).filter((k) => k !== 'credit'));
  const methodBox = h('div', { class: 'einv-methods' }, ...METHODS.map(([k, label]) =>
    h('label', { class: 'check' }, h('input', { type: 'checkbox', checked: chosen.has(k), onchange: (e) => { if (e.target.checked) chosen.add(k); else chosen.delete(k); } }), label)));
  const party = h('select', { 'aria-label': 'الحساب' }, h('option', { value: '' }, 'كل الحسابات'));
  const returns = h('input', { type: 'checkbox' });
  const result = h('div', {});
  const progress = h('div', {});
  let running = false;
  let stopAsked = false;

  const filter = () => ({ from: from.value, to: to.value, methods: [...chosen], party: party.value, returns: returns.checked });
  const kpi = (label, s, cls = '', sub = '') => h('div', { class: `kpi ${cls}` }, h('small', {}, label), h('b', { class: 'num' }, s.count.toLocaleString('en')), h('span', {}, sub || money(s.total_fils)));

  const jobBox = h('div', {});
  const STATUS = { running: ['info', 'جارٍ'], done: ['ok', 'اكتمل'], stopped: ['warn', 'توقف'] };
  async function showJob() {
    let j;
    try { j = await api.get('/api/jofotara/job'); } catch { return; }
    if (!j || !STATUS[j.status]) return setChildren(jobBox);
    const when = (iso) => (iso ? formatDateTime(iso) : '');
    setChildren(jobBox, h('section', { class: 'card' },
      h('div', { style: 'display:flex;gap:10px;align-items:center;flex-wrap:wrap' }, h('h3', {}, 'آخر ترحيل في الخلفية'), h('span', { class: `tag ${STATUS[j.status][0]}` }, STATUS[j.status][1]),
        h('span', { class: 'muted' }, `${formatDate(j.filter.from)} - ${formatDate(j.filter.to)} · بدأ ${when(j.started_at)}${j.user_name ? ` · ${j.user_name}` : ''}`)),
      h('p', {}, `أُرسلت ${Number(j.sent).toLocaleString('en')} فاتورة${j.failed ? `، ورُفضت ${j.failed}` : ''}${j.finished_at ? ` · انتهى ${when(j.finished_at)}` : ''}.`),
      j.stop ? h('p', { class: 'ai-error' }, j.stop) : null,
      j.errors?.length ? h('table', { class: 'mini' }, h('tbody', {}, ...j.errors.slice(0, 10).map((x) => h('tr', {}, h('td', { class: 'num' }, x.number || ''), h('td', {}, x.error || ''))))) : null));
  }

  let tab = 'todo';
  // طباعة فاتورة مرحَّلة: صفحة A4 وعليها رمز QR الراجع من نظام الفوترة.
  async function printOne(id) {
    try { printDocument(await api.get(`/api/documents/${id}`), 'a4'); } catch (err) { toast(err.message, 'error'); }
  }
  // ملخص المرحَّل في الفترة: العدد والقيمة، ثم تفصيل يومي.
  function printSummary(d, f) {
    const s = d.summary;
    const row = (k, v) => h('div', { class: 'p-row' }, h('span', {}, k), h('span', { class: 'num' }, v));
    const sheet = h('div', { class: 'paper a4' },
      h('div', { class: 'p-head' }, h('div', { class: 'p-name' }, d.seller.name || 'الصيدلية'),
        h('div', {}, 'ملخص الفواتير المرحَّلة إلى نظام الفوترة الوطني'),
        h('div', {}, `من ${formatDate(f.from)} إلى ${formatDate(f.to)}${f.party ? ` · الحساب: ${f.party}` : ''}`),
        d.seller.tin ? h('div', {}, `الرقم الضريبي: ${d.seller.tin}`) : null),
      row('عدد الفواتير المرحَّلة', d.sent_total.count.toLocaleString('en')),
      row('مرحَّلة من هذا البرنامج', `${s.sent.count.toLocaleString('en')} فاتورة · ${money(s.sent.total_fils)}`),
      row('مرحَّلة سابقاً من Smart', `${s.smart.count.toLocaleString('en')} فاتورة · ${money(s.smart.total_fils)}`),
      h('div', { class: 'p-row strong' }, h('span', {}, 'صافي قيمة المرحَّل (بعد طرح المرتجعات)'), h('span', { class: 'num' }, money(d.sent_total.total_fils))),
      row('غير مرحَّلة بعد (جاهزة + مرفوضة)', `${(s.ready.count + s.failed.count).toLocaleString('en')} فاتورة · ${money(s.ready.total_fils + s.failed.total_fils)}`),
      h('table', { class: 'p-lines' },
        h('thead', {}, h('tr', {}, h('th', {}, 'التاريخ'), h('th', {}, 'عدد الفواتير'), h('th', {}, 'منها مرتجعات'), h('th', {}, 'منها من Smart'), h('th', {}, 'القيمة'))),
        h('tbody', {}, ...d.sent_days.map((x) => h('tr', {}, h('td', { class: 'num' }, formatDate(x.date)), h('td', { class: 'num' }, x.count), h('td', { class: 'num' }, x.returns || ''), h('td', { class: 'num' }, x.smart || ''), h('td', { class: 'num' }, money(x.total_fils)))))),
      h('div', { class: 'p-foot' }, `طُبع ${formatDateTime(new Date().toISOString())}${session.user?.name ? ` · ${session.user.name}` : ''}`));
    printSheet(sheet, 'a4', 'ملخص الفواتير المرحَّلة');
  }

  async function show() {
    if (running) return;
    showJob();
    let d;
    try {
      d = await api.get(`/api/jofotara/batch?${new URLSearchParams({ ...filter(), methods: [...chosen].join(',') })}`);
    } catch (err) {
      return setChildren(result, h('p', { class: 'ai-error' }, err.message));
    }
    // قائمة الحسابات من فواتير الفترة نفسها.
    const keep = party.value;
    setChildren(party, h('option', { value: '' }, 'كل الحسابات'), ...d.parties.map((n) => h('option', { value: n, selected: n === keep }, n)));
    draw(d);
  }

  function sentTable(d) {
    if (!d.sent_rows.length) return h('p', { class: 'muted' }, 'لا فواتير مرحَّلة في هذه الفترة.');
    return h('div', {},
      h('div', { class: 'table-wrap' }, h('table', { 'data-sortable': '', style: 'width:100%' },
        h('thead', {}, h('tr', {}, h('th', {}, 'الرقم'), h('th', {}, 'النوع'), h('th', {}, 'التاريخ'), h('th', {}, 'الحساب'), h('th', {}, 'الإجمالي'), h('th', {}, 'رُحّلت'), h('th', {}, ''))),
        h('tbody', {}, ...d.sent_rows.map((r) => h('tr', {},
          h('td', {}, h('a', { href: '#', onclick: (e) => { e.preventDefault(); openDocument(r.id); } }, r.number)),
          h('td', {}, r.type === 'sale' ? 'مبيعات' : 'مرتجع مبيعات'),
          h('td', { class: 'num' }, formatDate(r.doc_date)),
          h('td', {}, r.party_name || ''),
          h('td', { class: 'num' }, money(r.total_fils)),
          h('td', {}, r.state === 'smart' ? h('span', { class: 'tag' }, 'من Smart') : h('span', { class: 'tag ok' }, r.einv_sent_at ? formatDateTime(`${r.einv_sent_at.replace(' ', 'T')}Z`) : 'مرحَّلة')),
          h('td', {}, h('button', { class: 'btn small', type: 'button', onclick: () => printOne(r.id) }, 'طباعة'))))))),
      d.sent_total.count > d.sent_rows.length ? h('p', { class: 'muted' }, `تظهر أحدث ${d.sent_rows.length.toLocaleString('en')} فاتورة من ${d.sent_total.count.toLocaleString('en')}. الملخص المطبوع يشمل الكل.`) : null);
  }

  function draw(d) {
    const s = d.summary;
    const todo = s.ready.count + s.failed.count;
    const sendBtn = h('button', { class: 'btn primary', type: 'button', disabled: !todo || !d.ready, onclick: () => run(todo, s.ready.total_fils + s.failed.total_fils) },
      `ترحيل ${todo.toLocaleString('en')} فاتورة إلى الفوترة`);
    setChildren(result,
      h('div', { class: 'kpis' },
        kpi('جاهزة للترحيل', s.ready, 'info'),
        kpi('رُفضت سابقاً وتُعاد', s.failed, s.failed.count ? 'warn' : ''),
        kpi('إجمالي المرحَّلة (صافي)', d.sent_total, 'ok'),
        kpi('مرحَّلة من هذا البرنامج', s.sent),
        kpi('مرحَّلة سابقاً من Smart', s.smart),
        kpi('مستثناة بطريقة الدفع', s.excluded),
        s.empty.count ? kpi('بلا قيمة', s.empty, '', 'لا تُرسل') : null),
      !d.ready ? h('p', { class: 'ai-error' }, 'بيانات الربط مع نظام الفوترة غير مكتملة. أكملها من التعريفات ← «الربط مع نظام الفوترة الوطني».') : null,
      session.mirror ? h('p', { class: 'muted' }, 'أنت على نسخة الويب: الترحيل يُطلب من هنا ويُنفّذه جهاز الصيدلية عند المزامنة القادمة، وتظهر نتيجته في بطاقة «آخر ترحيل» بعد المزامنة التي تليها.') : null,
      h('div', { style: 'display:flex;gap:10px;align-items:center;margin:10px 0' }, sendBtn,
        h('span', { class: 'muted' }, 'المرحَّل سابقاً لا يُرسل ثانية. الإرسال إلى دائرة الضريبة لا يُتراجع عنه.')),
      h('div', { class: 'tabs', style: 'display:flex;gap:8px;margin:14px 0 8px;flex-wrap:wrap;align-items:center' },
        h('button', { class: `btn small${tab === 'todo' ? ' primary' : ''}`, type: 'button', onclick: () => { tab = 'todo'; draw(d); } }, `غير المرحَّلة (${todo.toLocaleString('en')})`),
        h('button', { class: `btn small${tab === 'sent' ? ' primary' : ''}`, type: 'button', onclick: () => { tab = 'sent'; draw(d); } }, `المرحَّلة (${d.sent_total.count.toLocaleString('en')})`),
        h('span', { style: 'flex:1' }),
        h('button', { class: 'btn small', type: 'button', disabled: !d.sent_total.count, onclick: () => printSummary(d, filter()) }, 'طباعة ملخص المرحَّلة')),
      tab === 'sent' ? sentTable(d) : (
      d.rows.length ? h('div', { class: 'table-wrap' }, h('table', { 'data-sortable': '', style: 'width:100%' },
        h('thead', {}, h('tr', {}, h('th', {}, 'الرقم'), h('th', {}, 'النوع'), h('th', {}, 'التاريخ'), h('th', {}, 'الحساب'), h('th', {}, 'الدفع'), h('th', {}, 'الإجمالي'), h('th', {}, 'الحالة'))),
        h('tbody', {}, ...d.rows.map((r) => h('tr', {},
          h('td', {}, h('a', { href: '#', onclick: (e) => { e.preventDefault(); openDocument(r.id); } }, r.number)),
          h('td', {}, r.type === 'sale' ? 'مبيعات' : 'مرتجع مبيعات'),
          h('td', { class: 'num' }, formatDate(r.doc_date)),
          h('td', {}, r.party_name || ''),
          h('td', {}, r.methods.map((m) => LABEL[m] || m).join(' + ')),
          h('td', { class: 'num' }, money(r.total_fils)),
          h('td', {}, r.state === 'failed' ? h('span', { class: 'tag bad', title: r.einv_error || '' }, `رُفضت: ${(r.einv_error || '').slice(0, 60)}`) : h('span', { class: 'tag info' }, 'جاهزة'))))),
      ), todo > d.rows.length ? h('p', { class: 'muted' }, `تظهر أول ${d.rows.length} فاتورة من ${todo.toLocaleString('en')}.`) : null)
        : h('p', { class: 'muted' }, 'لا فواتير تنتظر الترحيل بهذه الشروط.')));
  }

  async function run(count, totalFils) {
    const f = filter();
    const ok = await confirmDialog({
      title: 'ترحيل إلى نظام الفوترة الوطني',
      message: `تُرسل ${count.toLocaleString('en')} فاتورة بمجموع ${money(totalFils)} من ${formatDate(f.from)} إلى ${formatDate(f.to)} إلى دائرة ضريبة الدخل والمبيعات. الإرسال لا يُتراجع عنه.`,
      confirmLabel: 'ترحيل',
    });
    if (!ok) return;
    if (session.mirror) {
      // من الويب: يُسجَّل طلباً، وجهاز الصيدلية يرحّل الفترة كلها في الخلفية.
      try {
        await api.post('/api/jofotara/batch-run', f);
      } catch (err) {
        setChildren(progress, h('section', { class: 'card' }, h('h3', {}, err.status === 202 ? 'سُجّل طلب الترحيل' : 'تعذر طلب الترحيل'),
          h('p', { class: err.status === 202 ? '' : 'ai-error' }, err.status === 202 ? 'يبدأ جهاز الصيدلية الترحيل عند المزامنة القادمة. عُد إلى هذه الشاشة بعد دقائق واضغط «عرض الفواتير» لترى النتيجة.' : err.message)));
      }
      return;
    }
    running = true; stopAsked = false;
    let cursor = '0:0'; let sent = 0; let tried = 0; const failed = []; let stop = null;
    const stopBtn = h('button', { class: 'btn small danger', type: 'button', onclick: () => { stopAsked = true; stopBtn.disabled = true; stopBtn.textContent = 'يتوقف بعد الدفعة الحالية…'; } }, 'إيقاف');
    const bar = h('div', { class: 'einv-bar' }, h('i', {}));
    const text = h('span', {}, 'يبدأ الترحيل…');
    setChildren(progress, h('section', { class: 'card' }, h('div', { style: 'display:flex;gap:12px;align-items:center' }, h('b', {}, 'الترحيل جارٍ'), text, h('span', { class: 'spacer', style: 'flex:1' }), stopBtn), bar));
    try {
      while (!stopAsked) {
        const r = await api.post('/api/jofotara/batch', { ...f, cursor, limit: 10 });
        tried += r.tried; sent += r.sent; failed.push(...r.failed); cursor = r.cursor;
        text.textContent = `أُرسلت ${sent.toLocaleString('en')} من ${count.toLocaleString('en')}${failed.length ? ` · رُفضت ${failed.length}` : ''}`;
        bar.firstChild.style.width = `${Math.min(100, (tried * 100) / Math.max(1, count))}%`;
        if (r.stop) { stop = r.stop; break; }
        if (!r.tried) break;
      }
    } catch (err) {
      stop = err.message;
    }
    running = false;
    setChildren(progress, h('section', { class: 'card' },
      h('h3', {}, stop ? 'توقف الترحيل' : stopAsked ? 'أُوقف الترحيل' : 'اكتمل الترحيل'),
      h('p', {}, `أُرسلت ${sent.toLocaleString('en')} فاتورة${failed.length ? `، ورُفضت ${failed.length}` : ''}.`),
      stop ? h('p', { class: 'ai-error' }, stop) : null,
      failed.length ? h('table', { class: 'mini' }, h('tbody', {}, ...failed.slice(0, 30).map((x) => h('tr', {}, h('td', { class: 'num' }, x.number || ''), h('td', {}, x.error || ''))))) : null));
    toast(stop ? 'توقف الترحيل. راجع السبب.' : `أُرسلت ${sent} فاتورة إلى الفوترة`, stop ? 'error' : 'success');
    show();
  }

  view.append(
    h('div', { class: 'page-head' }, h('h1', {}, 'الفوترة')),
    h('section', { class: 'card' }, h('h3', {}, 'ترحيل فواتير المبيعات إلى نظام الفوترة الوطني'),
      h('div', { class: 'rep-filters', style: 'margin-top:8px' },
        h('label', { class: 'rep-field' }, h('span', {}, 'من'), from), h('label', { class: 'rep-field' }, h('span', {}, 'إلى'), to),
        h('label', { class: 'rep-field' }, h('span', {}, 'الحساب'), party),
        h('label', { class: 'check' }, returns, 'مع مرتجعات المبيعات')),
      h('div', { style: 'margin-top:10px' }, h('div', { class: 'muted', style: 'margin-bottom:4px' }, 'طرق الدفع التي تُرحَّل (الفاتورة تُرحَّل إذا كانت كل طرق دفعها مختارة)'), methodBox),
      h('div', { style: 'margin-top:12px' }, h('button', { class: 'btn', type: 'button', onclick: show }, 'عرض الفواتير'))),
    progress, jobBox, result);
  show();
}
