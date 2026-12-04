// الذمم والشيكات: أرصدة الموردين والعملاء مع كشف الحساب والرصيد الافتتاحي، وسجل الشيكات وحالاتها.
import { api, lookups } from '../api.js';
import { h, money, formatDate, toast, setChildren, confirmDialog, promptDialog } from '../ui.js';
import { importSmartBalances } from '../stock-tools.js';

const toFils = (text) => Math.round(Number(String(text).replace(',', '.')) * 1000);
const ACTION = { deposited: 'إيداع في البنك', collected: 'تحصيل', returned: 'إعادة (مرتجع)', endorsed: 'تجيير', paid: 'صرف', pending: 'إعادة إلى الصندوق' };

export async function accountsPage(view) {
  if (window.__DEMO__) {
    view.append(h('div', { class: 'page-head' }, h('h1', {}, 'الذمم والشيكات')),
      h('div', { class: 'card' }, h('h3', {}, 'هذه الشاشة في البرنامج الفعلي'), h('p', {}, 'ذمم الموردين والعملاء وكشوف الحساب وسجل الشيكات تعمل في البرنامج الفعلي على Replit.')));
    return;
  }
  let tab = 'payables';
  const tabs = h('div', { class: 'seg' });
  const body = h('div', {});
  view.append(h('div', { class: 'page-head' }, h('h1', {}, 'الذمم والشيكات'), h('div', { class: 'spacer' }), tabs), body);
  const drawTabs = () => setChildren(tabs, ...[['payables', 'ذمم الموردين'], ['receivables', 'ذمم العملاء'], ['cheques', 'الشيكات']].map(([v, t]) =>
    h('button', { type: 'button', class: v === tab ? 'active' : '', 'aria-pressed': v === tab, onclick: () => { tab = v; drawTabs(); draw(); } }, t)));

  // كشف حساب في نافذة.
  async function statement(kind, params, onChange) {
    const box = h('div', { class: 'ai-body' }, h('p', { class: 'muted' }, 'جارٍ التحميل…'));
    const dialog = h('dialog', { class: 'ask ai-dialog', style: 'width:min(760px,96vw)' }, h('h3', {}, 'كشف حساب'), box,
      h('div', { class: 'actions' }, h('button', { class: 'btn', type: 'button', onclick: () => dialog.close() }, 'إغلاق')));
    dialog.addEventListener('close', () => dialog.remove());
    document.body.append(dialog);
    dialog.showModal();
    const load = async () => {
      try {
        const s = await api.get(`/api/accounts/statement?kind=${kind}&${new URLSearchParams(params)}`);
        dialog.querySelector('h3').textContent = `كشف حساب: ${s.title}`;
        setChildren(box,
          h('p', {}, kind === 'supplier' ? 'الرصيد المستحق للمورد: ' : 'الرصيد المستحق على العميل: ', h('b', { class: 'num' }, money(s.balance_fils))),
          s.rows.length ? h('div', { class: 'table-wrap' }, h('table', { class: 'grid' },
            h('thead', {}, h('tr', {}, h('th', {}, 'التاريخ'), h('th', {}, 'المستند'), h('th', {}, 'البيان'), h('th', { class: 'num' }, kind === 'supplier' ? 'له' : 'عليه'), h('th', { class: 'num' }, kind === 'supplier' ? 'دفعنا' : 'دفع'), h('th', { class: 'num' }, 'الرصيد'))),
            h('tbody', {}, ...s.rows.map((r) => h('tr', {}, h('td', { class: 'num' }, formatDate(r.date)), h('td', { class: 'num' }, r.number), h('td', {}, r.label),
              h('td', { class: 'num' }, r.plus_fils ? money(r.plus_fils) : ''), h('td', { class: 'num' }, r.minus_fils ? money(r.minus_fils) : ''), h('td', { class: 'num' }, h('b', {}, money(r.balance_fils)))))))) : h('p', { class: 'muted' }, 'لا حركات بعد.'),
          h('button', { class: 'btn small', type: 'button', style: 'margin-top:10px', onclick: async () => {
            const v = await promptDialog({ title: 'الرصيد الافتتاحي', label: 'الرصيد قبل بدء العمل على البرنامج، بالدينار (0 يحذفه)', value: '', save: (x) => { if (!Number.isFinite(toFils(x)) || x === '') throw new Error('اكتب مبلغاً صحيحاً'); return x; } });
            if (v === null) return;
            try {
              await api.put('/api/accounts/opening', { kind, ...params, amount_fils: toFils(v) });
              toast('حُفظ الرصيد الافتتاحي');
              load();
              onChange();
            } catch (err) {
              toast(err.message, 'error');
            }
          } }, 'تعديل الرصيد الافتتاحي'));
      } catch (err) {
        setChildren(box, h('p', { class: 'ai-error' }, err.message));
      }
    };
    load();
  }

  async function balances(kind) {
    const rows = await api.get(`/api/accounts/${kind}`);
    const isPay = kind === 'payables';
    const total = rows.reduce((s, r) => s + r.balance_fils, 0);
    const open = (r) => statement(isPay ? 'supplier' : 'customer', isPay ? { supplier_id: r.supplier_id } : { party_name: r.party_name }, draw);
    const picker = isPay
      ? h('select', {}, h('option', { value: 0 }, 'فتح كشف حساب مورد…'), ...lookups.suppliers.map((s) => h('option', { value: s.id }, s.name)))
      : h('input', { type: 'text', placeholder: 'اسم عميل لفتح كشفه ثم Enter' });
    if (isPay) picker.onchange = () => { if (Number(picker.value)) statement('supplier', { supplier_id: Number(picker.value) }, draw); picker.value = 0; };
    else picker.onkeydown = (e) => { if (e.key === 'Enter' && picker.value.trim()) statement('customer', { party_name: picker.value.trim() }, draw); };
    setChildren(body,
      h('div', { class: 'kpis' }, h('div', { class: `kpi ${isPay ? 'warn' : ''}` }, h('small', {}, isPay ? 'مجموع ما علينا للموردين' : 'مجموع ما لنا على العملاء'), h('b', { class: 'num' }, money(total)), h('span', {}, `${rows.length} حساب`))),
      h('div', { class: 'toolbar' }, picker,
        h('button', { class: 'btn', type: 'button', title: 'يحسب أرصدة الموردين والعملاء من نسخة Smart ويحفظها أرصدة افتتاحية', onclick: async () => { if (await importSmartBalances()) draw(); } }, 'قراءة الأرصدة من Smart'),
        h('span', { class: 'muted', style: 'align-self:center' }, 'اضغط على الحساب لفتح كشفه. الدفع والتحصيل من شاشة الصندوق.')),
      rows.length ? h('div', { class: 'table-wrap' }, h('table', { class: 'grid' },
        h('thead', {}, h('tr', {}, h('th', {}, isPay ? 'المورد' : 'العميل'), h('th', { class: 'num' }, 'افتتاحي'), h('th', { class: 'num' }, isPay ? 'مشتريات آجلة' : 'مبيعات ذمم'), h('th', { class: 'num' }, 'مرتجعات'), h('th', { class: 'num' }, isPay ? 'المدفوع' : 'المحصَّل'), h('th', { class: 'num' }, 'الرصيد'))),
        h('tbody', {}, ...rows.map((r) => h('tr', { tabIndex: 0, style: 'cursor:pointer', onclick: () => open(r), onkeydown: (e) => { if (e.key === 'Enter') open(r); } },
          h('td', {}, isPay ? r.supplier : r.party_name), h('td', { class: 'num' }, money(r.opening_fils)), h('td', { class: 'num' }, money(isPay ? r.purchases_fils : r.sales_fils)),
          h('td', { class: 'num' }, money(r.returns_fils)), h('td', { class: 'num' }, money(isPay ? r.paid_fils : r.received_fils)), h('td', { class: 'num' }, h('b', {}, money(r.balance_fils))))))))
        : h('div', { class: 'card' }, isPay ? 'لا ذمم للموردين بعد. الشراء الآجل يظهر هنا، وأدخل الأرصدة الافتتاحية من كشف حساب كل مورد.' : 'لا ذمم للعملاء بعد. البيع بالذمم يظهر هنا.'));
  }

  async function cheques() {
    const data = await api.get('/api/cheques');
    const dir = h('select', {}, h('option', { value: 'in' }, 'شيك مستلم من عميل'), h('option', { value: 'out' }, 'شيك صادر لمورد'));
    const number = h('input', { type: 'text', class: 'ltr', placeholder: 'رقم الشيك' });
    const bank = h('input', { type: 'text', placeholder: 'البنك' });
    const amount = h('input', { type: 'text', inputMode: 'decimal', class: 'num ltr', placeholder: '0.000' });
    const due = h('input', { type: 'date' });
    const party = h('input', { type: 'text', placeholder: 'صاحب الشيك أو المستفيد' });
    const supplier = h('select', {}, h('option', { value: 0 }, 'المورد (للشيك الصادر)'), ...lookups.suppliers.map((s) => h('option', { value: s.id }, s.name)));
    const add = async () => {
      try {
        await api.post('/api/cheques', { direction: dir.value, number: number.value, bank: bank.value, amount_fils: toFils(amount.value), due_date: due.value, party_name: party.value, supplier_id: Number(supplier.value) });
        toast('سُجّل الشيك');
        draw();
      } catch (err) {
        toast(err.message, 'error');
      }
    };
    const move = async (c, status) => {
      let extra = {};
      if (status === 'endorsed') {
        const to = await promptDialog({ title: 'تجيير الشيك', label: 'لمن جُيِّر الشيك؟', value: '', saveLabel: 'تجيير', save: (x) => { if (!x) throw new Error('اكتب الاسم'); return x; } });
        if (!to) return;
        extra = { endorsed_to: to };
      } else if (!(await confirmDialog({ title: ACTION[status], message: `الشيك ${c.number} بمبلغ ${money(c.amount_fils)}.`, confirmLabel: ACTION[status] }))) return;
      try {
        await api.post(`/api/cheques/${c.id}/status`, { status, ...extra });
        toast(`الشيك ${c.number}: ${data.labels[status]}`);
        draw();
      } catch (err) {
        toast(err.message, 'error');
      }
    };
    const today = new Date().toISOString().slice(0, 10);
    const TAG = { pending: 'info', deposited: 'warn', collected: 'ok', paid: 'ok', returned: 'bad', endorsed: 'off' };
    setChildren(body,
      h('div', { class: 'kpis' },
        h('div', { class: 'kpi' }, h('small', {}, 'شيكات مستلمة لم تُحصَّل'), h('b', { class: 'num' }, money(data.in_pending_fils))),
        h('div', { class: 'kpi warn' }, h('small', {}, 'شيكات صادرة لم تُصرف'), h('b', { class: 'num' }, money(data.out_pending_fils))),
        h('div', { class: `kpi ${data.returned_fils ? 'bad' : ''}` }, h('small', {}, 'شيكات مرتجعة'), h('b', { class: 'num' }, money(data.returned_fils)))),
      h('section', { class: 'card' }, h('h3', {}, 'تسجيل شيك'),
        h('div', { class: 'rep-filters' }, dir, number, bank, amount, due, party, supplier, h('button', { class: 'btn primary', type: 'button', onclick: add }, 'حفظ الشيك'))),
      data.rows.length ? h('div', { class: 'table-wrap' }, h('table', { class: 'grid' },
        h('thead', {}, h('tr', {}, h('th', {}, 'الاستحقاق'), h('th', {}, 'النوع'), h('th', {}, 'رقم الشيك'), h('th', {}, 'البنك'), h('th', {}, 'الاسم'), h('th', { class: 'num' }, 'المبلغ'), h('th', {}, 'الحالة'), h('th', {}, 'الإجراء'))),
        h('tbody', {}, ...data.rows.map((c) => h('tr', {},
          h('td', { class: `num ${['pending', 'deposited'].includes(c.status) && c.due_date <= today ? 'neg' : ''}` }, formatDate(c.due_date)),
          h('td', {}, c.direction === 'in' ? 'مستلم' : 'صادر'), h('td', { class: 'num' }, c.number), h('td', {}, c.bank || ''),
          h('td', {}, c.supplier_name || c.party_name || '', c.endorsed_to ? h('span', { class: 'muted' }, ` ← ${c.endorsed_to}`) : null),
          h('td', { class: 'num' }, money(c.amount_fils)), h('td', {}, h('span', { class: `tag ${TAG[c.status]}` }, c.status_label)),
          h('td', {}, h('div', { style: 'display:flex;gap:4px;flex-wrap:wrap' }, ...c.next.map((s) => h('button', { class: 'btn small', type: 'button', onclick: () => move(c, s) }, ACTION[s]))))))))) : h('div', { class: 'card' }, 'لا شيكات مسجلة بعد.'));
  }

  async function draw() {
    try {
      if (tab === 'cheques') await cheques();
      else await balances(tab);
    } catch (err) {
      setChildren(body, h('p', { class: 'ai-error' }, err.message));
    }
  }
  drawTabs();
  draw();
}
