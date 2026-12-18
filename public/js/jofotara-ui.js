// واجهة الربط مع نظام الفوترة الوطني: بطاقة الإعدادات وقواعد الإرسال، ولوحة حالة الفاتورة مع رمز QR.
import { api } from './api.js';
import { h, toast, setChildren } from './ui.js';
import { qrSvg } from './qr.js';

const METHODS = [['cash', 'نقدي'], ['card', 'بطاقة'], ['cliq', 'CLIQ'], ['wallet', 'محفظة'], ['credit', 'ذمم'], ['insurance', 'تأمين']];
export const einvSubmitted = (doc) => ['SUBMITTED', 'ALREADY_SUBMITTED'].includes(doc.einv_status);

// رمز QR المعتمد من الدائرة، للعرض وللطباعة.
export function einvQr(doc, cls = 'einv-qr') {
  if (!einvSubmitted(doc) || !doc.einv_qr) return null;
  const svg = qrSvg(doc.einv_qr);
  return svg ? h('div', { class: cls }, svg, h('small', {}, 'فاتورة معتمدة في نظام الفوترة الوطني')) : null;
}

// زر إرسال فاتورة واحدة. يعيد نتيجة الإرسال أو null.
export async function sendToEinv(doc) {
  try {
    const r = await api.post(`/api/jofotara/send/${doc.id}`);
    if (r.ok) toast(`اعتُمدت ${doc.number} في نظام الفوترة الوطني.`);
    else toast(`لم تُعتمد ${doc.number}: ${r.error}`, 'error');
    return r;
  } catch (err) {
    toast(err.message, 'error');
    return null;
  }
}

// لوحة حالة الفوترة داخل عرض المستند.
export function einvPanel(doc, onChange) {
  if (!['sale', 'sale_return'].includes(doc.type) || doc.legacy) return null;
  const box = h('section', { class: 'einv-panel' });
  const send = async (btn) => {
    btn.disabled = true;
    btn.textContent = 'جارٍ الإرسال…';
    try {
      const r = await api.post(`/api/jofotara/send/${doc.id}`);
      if (r.ok) toast(`اعتُمدت ${doc.number} في نظام الفوترة الوطني.`);
      else toast(`لم تُعتمد: ${r.error}`, 'error');
    } catch (err) {
      toast(err.message, 'error');
    }
    onChange();
  };
  const showLog = async () => {
    try {
      const rows = await api.get(`/api/jofotara/log/${doc.id}`);
      const dialog = h('dialog', { class: 'ask', style: 'width:min(640px,95vw)' }, h('h3', {}, `سجل الإرسال: ${doc.number}`),
        rows.length ? h('table', { class: 'mini' }, h('tbody', {}, ...rows.map((r) => h('tr', {}, h('td', { class: 'num' }, r.at), h('td', {}, r.status || ''), h('td', { class: 'num' }, r.http_status || ''), h('td', {}, r.message || ''), h('td', {}, r.user_name || ''))))) : h('p', { class: 'muted' }, 'لم تُرسل بعد.'),
        h('div', { class: 'actions' }, h('button', { class: 'btn', type: 'button', onclick: () => dialog.close() }, 'إغلاق')));
      dialog.addEventListener('close', () => dialog.remove());
      document.body.append(dialog);
      dialog.showModal();
    } catch (err) {
      toast(err.message, 'error');
    }
  };
  const sendBtn = (label) => { const b = h('button', { class: 'btn small primary', type: 'button' }, label); b.onclick = () => send(b); return b; };
  if (einvSubmitted(doc)) {
    setChildren(box, einvQr(doc), h('div', {}, h('span', { class: 'tag ok' }, 'معتمدة في الفوترة الوطنية'), h('div', { class: 'muted', style: 'margin-top:6px' }, 'الرمز يُطبع على الإيصال وفاتورة A4. لا تُعدَّل ولا تُحذف؛ التصحيح بمرتجع.'),
      h('button', { class: 'btn small', type: 'button', style: 'margin-top:8px', onclick: showLog }, 'عرض سجل الإرسال')));
  } else if (doc.einv_status === 'NOT_SUBMITTED') {
    setChildren(box, h('div', {}, h('span', { class: 'tag bad' }, 'رُفضت في الفوترة'), h('p', { class: 'ai-error', style: 'margin:8px 0' }, doc.einv_error || 'خطأ غير محدد'),
      h('div', { style: 'display:flex;gap:6px' }, sendBtn('إرسال مرة أخرى'), h('button', { class: 'btn small', type: 'button', onclick: showLog }, 'عرض سجل الإرسال'))));
  } else {
    setChildren(box, h('div', {}, h('span', { class: 'tag off' }, 'لم تُرسل إلى الفوترة'), h('div', { style: 'margin-top:8px' }, sendBtn('إرسال إلى الفوترة'))));
  }
  return box;
}

// بطاقة الإعدادات في التعريفات.
export function jofotaraCard() {
  const box = h('div', {});
  const card = h('section', { class: 'card', style: 'grid-column: 1 / -1' }, h('h3', {}, 'الربط مع نظام الفوترة الوطني (JoFotara)'), box);
  if (window.__DEMO__) {
    setChildren(box, h('p', { class: 'muted' }, 'إعدادات الربط وإرسال الفواتير ورمز QR تعمل في البرنامج الفعلي على Replit.'));
    return card;
  }
  async function draw() {
    let s;
    try {
      s = await api.get('/api/jofotara/settings');
    } catch (err) {
      return setChildren(box, h('p', { class: 'muted' }, err.message));
    }
    const clientId = h('input', { type: 'text', class: 'ltr', value: s.client_id, autocomplete: 'off', placeholder: 'Client ID من شاشة ربط الأجهزة' });
    const secret = h('input', { type: 'password', class: 'ltr', autocomplete: 'new-password', placeholder: s.has_secret ? 'محفوظ. اتركه فارغاً ليبقى' : 'Secret Key من شاشة ربط الأجهزة' });
    const income = h('input', { type: 'text', class: 'num ltr', value: s.income_source, placeholder: 'مثال: 16683693' });
    const tin = h('input', { type: 'text', class: 'num ltr', value: s.tin, placeholder: 'الرقم الضريبي للصيدلية' });
    const name = h('input', { type: 'text', value: s.name, placeholder: 'كما هو مسجل في ضريبة الدخل والمبيعات' });
    const zero = h('select', {}, h('option', { value: 'Z', selected: s.zero_category === 'Z' }, 'معفاة من الضريبة (Z)'), h('option', { value: 'O', selected: s.zero_category === 'O' }, 'خاضعة لنسبة الصفر (O)'));
    const taxKind = h('select', {}, h('option', { value: 'income', selected: s.tax_kind !== 'sales' }, 'ضريبة دخل (011 نقدي / 021 ذمم) — بلا ضريبة مبيعات'), h('option', { value: 'sales', selected: s.tax_kind === 'sales' }, 'ضريبة مبيعات عامة (012 نقدي / 022 ذمم)'));
    const methods = new Set(s.methods);
    const mode = h('select', {}, ...[['all', 'كل الحسابات'], ['except', 'كل الحسابات ما عدا المذكورة'], ['only', 'الحسابات المذكورة فقط']].map(([v, t]) => h('option', { value: v, selected: s.party_mode === v }, t)));
    const parties = h('textarea', { rows: 3, placeholder: 'اسم حساب في كل سطر، كما يُكتب في خانة اسم الحساب بالفاتورة' }, s.parties.join('\n'));
    const drawParties = () => { parties.hidden = mode.value === 'all'; };
    mode.onchange = drawParties;
    drawParties();
    const save = async () => {
      try {
        await api.put('/api/jofotara/settings', { client_id: clientId.value, secret: secret.value, income_source: income.value, tin: tin.value, name: name.value, zero_category: zero.value, tax_kind: taxKind.value,
          methods: [...methods], party_mode: mode.value, parties: parties.value.split('\n') });
        toast('حُفظت إعدادات الفوترة');
        draw();
      } catch (err) {
        toast(err.message, 'error');
      }
    };
    const sendPending = async (btn) => {
      btn.disabled = true;
      btn.textContent = 'جارٍ الإرسال…';
      try {
        const r = await api.post('/api/jofotara/send-pending');
        toast(`أُرسل ${r.sent} من ${r.tried}. المتبقي ${r.remaining}.${r.failed.length ? ` أول خطأ: ${r.failed[0].error}` : ''}`, r.failed.length ? 'warning' : 'success');
      } catch (err) {
        toast(err.message, 'error');
      }
      draw();
    };
    const pendingBtn = h('button', { class: 'btn', type: 'button', disabled: !s.ready || !s.unsent }, `إرسال حسب القواعد (${s.unsent})`);
    pendingBtn.onclick = () => sendPending(pendingBtn);
    setChildren(box,
      h('p', { class: s.ready ? 'ai-summary ok' : 'ai-summary warn' }, s.ready ? `الربط جاهز. معتمدة: ${s.sent} · تنطبق عليها القواعد ولم تُرسل: ${s.unsent} · مرفوضة: ${s.rejected} · خارج القواعد: ${s.skipped}` : 'أكمل الحقول الخمسة الأولى ليعمل الإرسال. تجدها في موقع الفوترة ← ربط الأجهزة.'),
      h('div', { class: 'fields' },
        h('div', { class: 'field w6' }, h('label', {}, 'رقم المستخدم (Client ID)'), clientId),
        h('div', { class: 'field w6' }, h('label', {}, 'المفتاح السري (Secret Key)'), secret, h('div', { class: 'hint' }, 'يُحفظ في قاعدة البرنامج ولا يُعرض بعد الحفظ.')),
        h('div', { class: 'field w3' }, h('label', {}, 'تسلسل مصدر الدخل'), income),
        h('div', { class: 'field w3' }, h('label', {}, 'الرقم الضريبي'), tin),
        h('div', { class: 'field w6' }, h('label', {}, 'اسم البائع المسجل'), name),
        h('div', { class: 'field w6' }, h('label', {}, 'نوع الفاتورة الضريبي (حسب تسجيل الصيدلية في بوابة الفوترة)'), taxKind),
        h('div', { class: 'field w6' }, h('label', {}, 'المواد بضريبة 0% تُرسل على أنها'), zero)),
      h('h4', { class: 'bs-head' }, 'قواعد الإرسال'),
      h('p', { class: 'muted' }, 'لا يُرسل البرنامج أي فاتورة تلقائياً. الإرسال بزر «إرسال إلى الفوترة» داخل كل فاتورة مبيعات، أو بزر «إرسال حسب القواعد» أدناه.'),
      h('div', { style: 'margin:10px 0 4px' }, 'طرق الدفع التي تُرسل فواتيرها:'),
      h('div', { class: 'perm-grid', style: 'grid-template-columns:repeat(auto-fill,minmax(120px,1fr))' }, ...METHODS.map(([v, t]) =>
        h('label', { class: 'check' }, h('input', { type: 'checkbox', checked: methods.has(v), onchange: (e) => { if (e.target.checked) methods.add(v); else methods.delete(v); } }), ` ${t}`))),
      h('div', { class: 'fields' }, h('div', { class: 'field w6' }, h('label', {}, 'الحسابات'), mode), h('div', { class: 'field w6' }, parties)),
      h('p', { class: 'hint' }, 'القواعد تحكم زر «إرسال حسب القواعد» فقط. زر الإرسال داخل الفاتورة يرسلها دائماً. الفاتورة المقسّمة تدخل إن كانت إحدى طرق دفعها مشمولة.'),
      h('div', { style: 'display:flex;gap:8px;margin-top:10px' }, h('button', { class: 'btn primary', type: 'button', onclick: save }, 'حفظ إعدادات الفوترة'), pendingBtn));
  }
  draw();
  return card;
}
