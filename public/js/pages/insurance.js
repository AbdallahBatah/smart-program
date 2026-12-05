// التأمين: شركات التأمين وفئاتها، المرضى، والمطالبات.
import { api } from '../api.js';
import { h, money, formatDate, toast, setChildren, confirmDialog, promptDialog } from '../ui.js';
import { session } from '../auth-ui.js';
import { openDocument } from './documents.js';

const toFils = (text) => Math.round(Number(String(text).replace(',', '.')) * 1000);
const STATUS = { sent: ['info', 'مرسلة'], partial: ['warn', 'محصَّلة جزئياً'], closed: ['ok', 'مغلقة'] };

export async function insurancePage(view) {
  if (window.__DEMO__) {
    view.append(h('div', { class: 'page-head' }, h('h1', {}, 'التأمين والمرضى')),
      h('div', { class: 'card' }, h('h3', {}, 'هذه الشاشة في البرنامج الفعلي'), h('p', {}, 'شركات التأمين وفئاتها، المرضى، البيع على التأمين، والمطالبات تعمل في البرنامج الفعلي على Replit.')));
    return;
  }
  let tab = 'claims';
  let companies = [];
  const tabs = h('div', { class: 'seg' });
  const body = h('div', {});
  view.append(h('div', { class: 'page-head' }, h('h1', {}, 'التأمين والمرضى'), h('div', { class: 'spacer' }), tabs), body);
  const drawTabs = () => setChildren(tabs, ...[['claims', 'المطالبات'], ['companies', 'الشركات والفئات'], ['patients', 'المرضى']].map(([v, t]) =>
    h('button', { type: 'button', class: v === tab ? 'active' : '', 'aria-pressed': v === tab, onclick: () => { tab = v; drawTabs(); draw(); } }, t)));
  const run = async (fn) => { try { await fn(); } catch (err) { toast(err.message, 'error'); } };

  // ---------- الشركات والفئات ----------
  function drawCompanies() {
    const name = h('input', { type: 'text', placeholder: 'اسم شركة التأمين' });
    const copay = h('input', { type: 'text', inputMode: 'decimal', class: 'num ltr', placeholder: 'تحمّل المريض %', style: 'width:140px' });
    const isAdmin = !session.has_users || session.user?.role === 'admin';
    setChildren(body,
      !isAdmin ? h('p', { class: 'muted' }, 'إضافة شركات التأمين وتعديلها وحذفها للمدير فقط.') : h('section', { class: 'card' }, h('h3', {}, 'شركة جديدة'),
        h('div', { class: 'rep-filters' }, name, copay, h('button', { class: 'btn primary', type: 'button', onclick: () => run(async () => {
          await api.post('/api/insurance/companies', { name: name.value, copay_pct: Number(copay.value) || 0 });
          toast('أُضيفت الشركة مع فئة «عام». أضف فئاتها الأخرى من بطاقتها.');
          draw();
        }) }, 'إضافة الشركة'))),
      ...companies.map((c) => {
        const cName = h('input', { type: 'text', placeholder: 'اسم الفئة (أولى، ثانية…)' });
        const cCopay = h('input', { type: 'text', inputMode: 'decimal', class: 'num ltr', placeholder: 'تحمّل %', style: 'width:100px' });
        const cDisc = h('input', { type: 'text', inputMode: 'decimal', class: 'num ltr', placeholder: 'خصم الشركة %', style: 'width:120px' });
        return h('section', { class: 'card' },
          h('div', { style: 'display:flex;gap:10px;align-items:center' }, h('h3', {}, c.name), c.is_active ? null : h('span', { class: 'tag off' }, 'موقوفة'), h('span', { class: `tag ${c.balance_fils > 0 ? 'warn' : 'info'}`, title: 'الذمة على الشركة: الرصيد المنقول + مبيعات الذمم − المردودات − المقبوض' }, `الذمة ${money(c.balance_fils || 0)}`), h('div', { class: 'spacer', style: 'flex:1' }),
            ...(isAdmin ? [
              h('button', { class: 'btn small', type: 'button', onclick: () => promptDialog({ title: `تعديل اسم الشركة`, label: 'اسم شركة التأمين', value: c.name, save: async (v) => { await api.put(`/api/insurance/companies/${c.id}`, { ...c, name: v }); toast('عُدّل اسم الشركة وانتقل إلى فواتيرها وذمتها'); draw(); } }) }, 'تعديل'),
              h('button', { class: 'btn small', type: 'button', onclick: () => run(async () => { await api.put(`/api/insurance/companies/${c.id}`, { ...c, is_active: !c.is_active }); draw(); }) }, c.is_active ? 'إيقاف' : 'تفعيل'),
              h('button', { class: 'btn small danger', type: 'button', onclick: () => run(async () => {
                if (!(await confirmDialog({ title: 'حذف شركة التأمين', message: `تُحذف «${c.name}» وفئاتها نهائياً. لا يمكن التراجع.`, confirmLabel: 'حذف', danger: true }))) return;
                await api.del(`/api/insurance/companies/${c.id}`);
                toast(`حُذفت «${c.name}»`);
                draw();
              }) }, 'حذف')] : [])),
          h('table', { class: 'mini' }, h('thead', {}, h('tr', {}, h('th', {}, 'الفئة'), h('th', {}, 'تحمّل المريض %'), h('th', {}, 'خصم الشركة %'), h('th', {}, ''))),
            h('tbody', {}, ...c.classes.map((k) => {
              const a = h('input', { type: 'text', class: 'num ltr', value: k.copay_pct, style: 'width:80px', 'aria-label': 'تحمّل المريض' });
              const d = h('input', { type: 'text', class: 'num ltr', value: k.discount_pct, style: 'width:80px', 'aria-label': 'خصم الشركة' });
              return h('tr', {}, h('td', {}, k.name), h('td', {}, a), h('td', {}, d), h('td', {}, h('button', { class: 'btn small', type: 'button', onclick: () => run(async () => {
                await api.post(`/api/insurance/companies/${c.id}/classes`, { id: k.id, name: k.name, copay_pct: Number(a.value) || 0, discount_pct: Number(d.value) || 0 });
                toast(`حُفظت فئة «${k.name}»`);
                draw();
              }) }, 'حفظ')));
            }))),
          h('div', { class: 'rep-filters', style: 'margin-top:10px' }, cName, cCopay, cDisc, h('button', { class: 'btn small', type: 'button', onclick: () => run(async () => {
            await api.post(`/api/insurance/companies/${c.id}/classes`, { name: cName.value, copay_pct: Number(cCopay.value) || 0, discount_pct: Number(cDisc.value) || 0 });
            draw();
          }) }, 'إضافة فئة')));
      }));
  }

  // ---------- المرضى ----------
  async function drawPatients() {
    let editing = null;
    // إعدادات نقاط الولاء.
    const loy = await api.get('/api/loyalty/settings');
    const lOn = h('input', { type: 'checkbox', checked: loy.enabled });
    const lRate = h('input', { type: 'text', inputMode: 'decimal', class: 'num ltr', value: loy.rate, style: 'width:90px' });
    const lValue = h('input', { type: 'text', inputMode: 'decimal', class: 'num ltr', value: (loy.value_fils / 1000).toFixed(3), style: 'width:90px' });
    const loyaltyCard = h('section', { class: 'card' }, h('h3', {}, 'نقاط الولاء'),
      h('div', { class: 'rep-filters', style: 'margin-top:8px' },
        h('label', { class: 'check' }, lOn, ' مفعّلة'),
        h('label', {}, 'نقاط لكل دينار مدفوع '), lRate, h('label', {}, 'قيمة النقطة عند الاستبدال (دينار) '), lValue,
        h('button', { class: 'btn', type: 'button', onclick: () => run(async () => {
          await api.put('/api/loyalty/settings', { enabled: lOn.checked, rate: Number(lRate.value), value_fils: toFils(lValue.value) });
          toast('حُفظت إعدادات نقاط الولاء');
        }) }, 'حفظ')),
      h('p', { class: 'hint' }, 'المريض المعرَّف يكسب النقاط عند اختياره في فاتورة البيع (زر «مريض»)، مع نقاط المادة إن عُرّفت في بطاقتها. يستبدلها خصماً من الزر نفسه. حذف الفاتورة يلغي نقاطها.'));
    const search = h('input', { type: 'search', placeholder: 'ابحث بالاسم أو الهاتف أو رقم البطاقة' });
    const list = h('div', {});
    const name = h('input', { type: 'text', placeholder: 'اسم المريض' });
    const phone = h('input', { type: 'text', class: 'ltr', placeholder: 'الهاتف' });
    const company = h('select', {}, h('option', { value: 0 }, 'بلا تأمين'), ...companies.map((c) => h('option', { value: c.id }, c.name)));
    const cls = h('select', {});
    const card = h('input', { type: 'text', class: 'ltr', placeholder: 'رقم بطاقة التأمين' });
    const disc = h('input', { type: 'text', inputMode: 'decimal', class: 'num ltr', placeholder: 'خصم ثابت %', style: 'width:120px' });
    const title = h('h3', {}, 'مريض جديد');
    const drawCls = (sel) => setChildren(cls, ...(companies.find((c) => c.id === Number(company.value))?.classes || []).map((k) => h('option', { value: k.id, selected: k.id === sel }, k.name)));
    company.onchange = () => drawCls();
    const reset = () => { editing = null; title.textContent = 'مريض جديد'; for (const el of [name, phone, card, disc]) el.value = ''; company.value = 0; drawCls(); };
    const load = async () => {
      const rows = await api.get(`/api/patients?q=${encodeURIComponent(search.value.trim())}`);
      setChildren(list, rows.length ? h('div', { class: 'table-wrap' }, h('table', { class: 'grid' },
        h('thead', {}, h('tr', {}, h('th', {}, 'المريض'), h('th', {}, 'الهاتف'), h('th', {}, 'التأمين'), h('th', {}, 'البطاقة'), h('th', { class: 'num' }, 'خصم %'), h('th', { class: 'num' }, 'النقاط'), h('th', {}, ''))),
        h('tbody', {}, ...rows.map((p) => h('tr', {}, h('td', {}, h('b', {}, p.name)), h('td', { class: 'num' }, p.phone || ''), h('td', {}, p.company_name ? `${p.company_name} · ${p.class_name || ''}` : ''),
          h('td', { class: 'num' }, p.card_no || ''), h('td', { class: 'num' }, p.discount_pct || ''), h('td', { class: 'num' }, h('b', {}, p.points || 0)),
          h('td', {}, h('div', { style: 'display:flex;gap:4px' },
            h('button', { class: 'btn small', type: 'button', onclick: () => { editing = p; title.textContent = `تعديل: ${p.name}`; name.value = p.name; phone.value = p.phone || ''; company.value = p.company_id || 0; drawCls(p.class_id); card.value = p.card_no || ''; disc.value = p.discount_pct || ''; name.focus(); } }, 'تعديل'),
            h('button', { class: 'btn small', type: 'button', onclick: () => history(p) }, 'عرض السجل'),
            h('button', { class: 'btn small', type: 'button', title: 'إضافة أو خصم نقاط يدوياً', onclick: async () => {
              const input = h('input', { type: 'number', class: 'num', placeholder: 'مثال: 50 أو -20' });
              const dialog = h('dialog', { class: 'ask' }, h('h3', {}, `تعديل نقاط ${p.name}`), h('p', { class: 'muted' }, `الرصيد الحالي ${p.points || 0} نقطة. الموجب يضيف والسالب يخصم.`), input,
                h('div', { class: 'actions' }, h('button', { class: 'btn primary', type: 'button', onclick: () => run(async () => { await api.post(`/api/patients/${p.id}/points`, { points: Number(input.value) }); dialog.close(); toast('عُدّل رصيد النقاط'); load(); }) }, 'حفظ'),
                  h('button', { class: 'btn', type: 'button', onclick: () => dialog.close() }, 'إلغاء')));
              dialog.addEventListener('close', () => dialog.remove());
              document.body.append(dialog);
              dialog.showModal();
              input.focus();
            } }, 'نقاط')))))))) : h('div', { class: 'card' }, 'لا مرضى مطابقون. أضف المريض من النموذج أعلاه.'));
    };
    let timer;
    search.oninput = () => { clearTimeout(timer); timer = setTimeout(() => run(load), 250); };
    setChildren(body, loyaltyCard,
      h('section', { class: 'card' }, title,
        h('div', { class: 'rep-filters', style: 'margin-top:8px' }, name, phone, company, cls, card, disc,
          h('button', { class: 'btn primary', type: 'button', onclick: () => run(async () => {
            const b = { name: name.value, phone: phone.value, company_id: Number(company.value), class_id: Number(cls.value), card_no: card.value, discount_pct: Number(disc.value) || 0 };
            if (editing) await api.put(`/api/patients/${editing.id}`, b); else await api.post('/api/patients', b);
            toast(editing ? 'حُفظ المريض' : 'أُضيف المريض');
            reset();
            load();
          }) }, 'حفظ المريض'),
          h('button', { class: 'btn', type: 'button', onclick: reset }, 'تراجع'))),
      h('div', { class: 'toolbar' }, h('div', { class: 'search' }, search)), list);
    reset();
    await load();
  }
  async function history(p) {
    const box = h('div', { class: 'ai-body' }, h('p', { class: 'muted' }, 'جارٍ التحميل…'));
    const dialog = h('dialog', { class: 'ask ai-dialog', style: 'width:min(640px,95vw)' }, h('h3', {}, `سجل المريض: ${p.name}`), box,
      h('div', { class: 'actions' }, h('button', { class: 'btn', type: 'button', onclick: () => dialog.close() }, 'إغلاق')));
    dialog.addEventListener('close', () => dialog.remove());
    document.body.append(dialog);
    dialog.showModal();
    run(async () => {
      const r = await api.get(`/api/patients/${p.id}/history`);
      setChildren(box,
        h('section', { class: 'ai-sec' }, h('h4', {}, 'الأدوية التي صُرفت له'),
          r.items.length ? h('table', { class: 'mini' }, h('tbody', {}, ...r.items.map((i) => h('tr', {}, h('td', { class: 'ltr' }, i.name), h('td', { class: 'num' }, `${i.times} مرة`), h('td', { class: 'num' }, formatDate(i.last_date)))))) : h('p', { class: 'muted' }, 'لا مشتريات مسجلة باسمه بعد.')),
        r.invoices.length ? h('section', { class: 'ai-sec' }, h('h4', {}, 'آخر الفواتير'),
          h('table', { class: 'mini' }, h('tbody', {}, ...r.invoices.slice(0, 15).map((d) => h('tr', { style: 'cursor:pointer', onclick: () => { dialog.close(); openDocument(d.id); } },
            h('td', { class: 'num' }, d.number), h('td', { class: 'num' }, formatDate(d.doc_date)), h('td', { class: 'num' }, money(d.total_fils)), h('td', {}, d.insurance_fils ? `تأمين ${money(d.insurance_fils)}` : '')))))) : null);
    });
  }

  // ---------- المطالبات ----------
  async function drawClaims() {
    const today = new Date().toISOString().slice(0, 10);
    const company = h('select', {}, ...companies.map((c) => h('option', { value: c.id }, c.name)));
    const from = h('input', { type: 'date', value: `${today.slice(0, 7)}-01` });
    const to = h('input', { type: 'date', value: today });
    const preview = h('div', {});
    const claims = await api.get('/api/insurance/claims');
    const show = () => run(async () => {
      const u = await api.get(`/api/insurance/unclaimed?company_id=${company.value}&from=${from.value}&to=${to.value}`);
      setChildren(preview, u.rows.length ? h('div', {},
        h('p', {}, `${u.rows.length} فاتورة · حصة الشركة ${money(u.gross_fils)} · خصم الشركة ${money(u.discount_fils)} · `, h('b', {}, `المطلوب ${money(u.total_fils)}`)),
        h('div', { class: 'table-wrap' }, h('table', { class: 'grid' },
          h('thead', {}, h('tr', {}, h('th', {}, 'الفاتورة'), h('th', {}, 'التاريخ'), h('th', {}, 'المريض'), h('th', {}, 'البطاقة'), h('th', {}, 'الفئة'), h('th', {}, 'الموافقة'), h('th', { class: 'num' }, 'الإجمالي'), h('th', { class: 'num' }, 'حصة الشركة'))),
          h('tbody', {}, ...u.rows.map((r) => h('tr', { style: 'cursor:pointer', onclick: () => openDocument(r.id) }, h('td', { class: 'num' }, r.number), h('td', { class: 'num' }, formatDate(r.doc_date)), h('td', {}, r.patient || ''),
            h('td', { class: 'num' }, r.card_no || ''), h('td', {}, r.class_name || ''), h('td', { class: 'num' }, r.approval_no || ''), h('td', { class: 'num' }, money(r.total_fils)), h('td', { class: 'num' }, money(r.insurance_fils))))))),
        h('button', { class: 'btn primary', type: 'button', style: 'margin-top:10px', onclick: () => run(async () => {
          const c = await api.post('/api/insurance/claims', { company_id: Number(company.value), from: from.value, to: to.value });
          toast(`أُنشئت المطالبة ${c.number} بقيمة ${money(c.total_fils)}`);
          draw();
        }) }, 'إنشاء المطالبة')) : h('p', { class: 'muted' }, 'لا فواتير تأمين غير مطالَب بها لهذه الشركة في الفترة.'));
    });
    const settle = (c) => {
      const col = h('input', { type: 'text', inputMode: 'decimal', class: 'num ltr', value: (c.collected_fils / 1000).toFixed(3) });
      const rej = h('input', { type: 'text', inputMode: 'decimal', class: 'num ltr', value: (c.rejected_fils / 1000).toFixed(3) });
      const dialog = h('dialog', { class: 'ask' }, h('h3', {}, `تحصيل المطالبة ${c.number}`), h('p', {}, 'المطلوب: ', h('b', { class: 'num' }, money(c.total_fils))),
        h('div', { class: 'fields' }, h('div', { class: 'field w6' }, h('label', {}, 'إجمالي المحصَّل'), col), h('div', { class: 'field w6' }, h('label', {}, 'إجمالي المرفوض'), rej)),
        h('div', { class: 'actions' }, h('button', { class: 'btn primary', type: 'button', onclick: () => run(async () => {
          await api.put(`/api/insurance/claims/${c.id}`, { collected_fils: toFils(col.value), rejected_fils: toFils(rej.value) });
          dialog.close();
          toast(`حُدّثت المطالبة ${c.number}`);
          draw();
        }) }, 'حفظ'), h('button', { class: 'btn', type: 'button', onclick: () => dialog.close() }, 'إلغاء')));
      dialog.addEventListener('close', () => dialog.remove());
      document.body.append(dialog);
      dialog.showModal();
      col.select();
    };
    const due = claims.reduce((s, c) => s + c.due_fils, 0);
    setChildren(body,
      h('div', { class: 'kpis' }, h('div', { class: `kpi ${due ? 'warn' : ''}` }, h('small', {}, 'مستحق على شركات التأمين'), h('b', { class: 'num' }, money(due)), h('span', {}, `${claims.filter((c) => c.status !== 'closed').length} مطالبة مفتوحة`))),
      companies.length ? h('section', { class: 'card' }, h('h3', {}, 'مطالبة جديدة'),
        h('div', { class: 'rep-filters', style: 'margin-top:8px' }, company, from, to, h('button', { class: 'btn', type: 'button', onclick: show }, 'عرض الفواتير')), preview)
        : h('div', { class: 'card' }, 'عرّف شركات التأمين أولاً من تبويب «الشركات والفئات».'),
      claims.length ? h('div', { class: 'table-wrap' }, h('table', { class: 'grid' },
        h('thead', {}, h('tr', {}, h('th', {}, 'المطالبة'), h('th', {}, 'الشركة'), h('th', {}, 'الفترة'), h('th', { class: 'num' }, 'الفواتير'), h('th', { class: 'num' }, 'المطلوب'), h('th', { class: 'num' }, 'المحصَّل'), h('th', { class: 'num' }, 'المرفوض'), h('th', { class: 'num' }, 'المتبقي'), h('th', {}, 'الحالة'), h('th', {}, ''))),
        h('tbody', {}, ...claims.map((c) => h('tr', {}, h('td', { class: 'num' }, c.number), h('td', {}, c.company_name), h('td', { class: 'num' }, `${formatDate(c.from_date)} - ${formatDate(c.to_date)}`), h('td', { class: 'num' }, c.invoices),
          h('td', { class: 'num' }, money(c.total_fils)), h('td', { class: 'num' }, money(c.collected_fils)), h('td', { class: 'num' }, money(c.rejected_fils)), h('td', { class: 'num' }, h('b', {}, money(c.due_fils))),
          h('td', {}, h('span', { class: `tag ${STATUS[c.status][0]}` }, STATUS[c.status][1])),
          h('td', {}, h('div', { style: 'display:flex;gap:4px' },
            h('button', { class: 'btn small', type: 'button', onclick: () => settle(c) }, 'تحصيل'),
            c.collected_fils || c.rejected_fils ? null : h('button', { class: 'btn small', type: 'button', onclick: async () => {
              if (!(await confirmDialog({ title: `إلغاء المطالبة ${c.number}`, message: 'تعود فواتيرها غير مطالَب بها.', confirmLabel: 'إلغاء المطالبة', danger: true }))) return;
              run(async () => { await api.del(`/api/insurance/claims/${c.id}`); draw(); });
            } }, 'حذف')))))))) : null);
  }

  async function draw() {
    await run(async () => {
      companies = await api.get('/api/insurance/companies');
      if (tab === 'companies') drawCompanies();
      else if (tab === 'patients') await drawPatients();
      else await drawClaims();
    });
  }
  drawTabs();
  draw();
}
