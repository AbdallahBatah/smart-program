import { api } from '../api.js';
import { h, money, formatDate, toast, setChildren, crudToolbar, confirmDialog, promptDialog } from '../ui.js';
import { takeEdit } from '../edit-bus.js';
import { checkInteractions } from '../ai-tools.js';
import { sendToEinv, einvSubmitted } from '../jofotara-ui.js';
import { toFils, fromFils } from '../pricing.js';
import { calcSale, parseSaleQty } from '../docs-calc.js';
import { itemPicker } from '../item-picker.js';
import { PAY_LABEL, openDocument, documentsChanged } from './documents.js';
import { printDocument } from '../print.js';
import { openPriceCheck, openMovements } from './item-tools.js';
import { openQuickSearch, openCashSummary } from '../insights-ui.js';
import { scanSummary } from '../gs1.js';
import { recordLocalSale } from '../offline.js';
import { can } from '../auth-ui.js';

const todayIso = () => new Date().toISOString().slice(0, 10);
const UNIT_LABEL = { strip: 'شريط', pill: 'حبة' };

// الفواتير المفتوحة تبقى في الذاكرة عند التنقل بين الصفحات.
const tabs = [newTab()];
let activeTab = 0;
let tabCounter = 1;
// آخر فاتورة حُفظت في هذه الجلسة: تظهر رسالة تأكيدها حتى إضافة أول مادة للفاتورة التالية.
let lastSaved = null;

function newTab() {
  return { lines: [], discountType: 'pct', discountValue: '', party: '', received: '' };
}

// وحدات التجزئة المتاحة للمادة.
function retailUnits(item) {
  const units = [];
  if (item.strips_per_box > 1 && item.strip_fils) units.push('strip');
  if (item.pills_per_strip > 1 && item.pill_fils) units.push('pill');
  return units;
}

function activeOffer(item) {
  const now = todayIso();
  return item.offer_fils && item.offer_from <= now && item.offer_to >= now ? item.offer_fils : null;
}

export async function salesPage(view) {
  const tabBar = h('div', { class: 'pos-tabs', role: 'tablist' });
  const tbody = h('tbody');
  const tableWrap = h('div', { class: 'table-wrap' });
  const totalAmount = h('div', { class: 'amount num' }, '0.000');
  const totalSub = h('div', { class: 'sub' });
  const discType = h('select', { 'aria-label': 'نوع الخصم' },
    h('option', { value: 'pct' }, 'خصم %'), h('option', { value: 'amount' }, 'خصم مبلغ'), h('option', { value: 'final' }, 'السعر النهائي'));
  const discValue = h('input', { type: 'text', inputMode: 'decimal', class: 'num ltr', placeholder: '0', 'aria-label': 'قيمة الخصم', title: 'اكتب قيمة سالبة (مثل -1) لزيادة مبلغ الفاتورة إذا أُخذ من الزبون أكثر من السعر' });
  const party = h('input', { type: 'text', placeholder: 'اسم الحساب (للذمم والتأمين)' });
  const received = h('input', { type: 'text', inputMode: 'decimal', class: 'num ltr', placeholder: 'المبلغ المستلم' });
  const change = h('b', { class: 'num' }, '—');
  const todayBox = h('div', { class: 'today' });
  const picker = itemPicker({ placeholder: 'امسح الباركود أو اكتب اسم المادة ثم Enter', onPick: addItem, stockFirst: true });

  const tab = () => tabs[activeTab];

  function discount() {
    const t = tab();
    if (t.discountValue === '' || !Number.isFinite(Number(t.discountValue))) return null;
    if (t.discountType === 'pct') return { type: 'pct', value: Number(t.discountValue) };
    return { type: t.discountType, value: toFils(t.discountValue) };
  }

  // سعر العلبة في السطر: السعر المعدَّل إن كتبه البائع (أقل أو أكثر)، وإلا سعر العرض أو التشغيلة. سعر التجزئة يتبعه بالنسبة.
  const listPrice = (l) => activeOffer(l.item) ?? l.lot.sale_fils;
  const customPrice = (l) => { const f = l.price === undefined || l.price === '' ? null : toFils(l.price); return Number.isInteger(f) && f > 0 && f !== listPrice(l) ? f : null; };
  const boxPrice = (l) => customPrice(l) ?? listPrice(l);
  const unitPrice = (l) => {
    const base = l.unit === 'strip' ? l.item.strip_fils : l.item.pill_fils;
    return customPrice(l) && base && listPrice(l) > 0 ? Math.round((base * customPrice(l)) / listPrice(l)) : base;
  };
  function lineForCalc(l) {
    const q = parseSaleQty(l.qty) || { boxes: 0, units: 0 };
    return {
      boxes: q.boxes, units: q.units, box_fils: boxPrice(l),
      unit_fils: unitPrice(l),
      discount_pct: Number(l.disc) || 0, tax_pct: l.item.tax_pct,
    };
  }
  const calc = () => calcSale({ lines: tab().lines.map(lineForCalc), discount: discount() });

  function refreshTotals() {
    const t = tab();
    const c = calc();
    t.lines.forEach((l, i) => { if (l.totalCell) l.totalCell.textContent = money(c.lines[i].net_fils); });
    totalAmount.textContent = money(c.total_fils);
    setChildren(totalSub, 
      h('span', {}, 'المجموع ', h('span', { class: 'num' }, money(c.gross_fils))),
      c.line_discount_fils + c.invoice_discount_fils
        ? h('span', {}, c.line_discount_fils + c.invoice_discount_fils < 0 ? 'زيادة ' : 'الخصم ', h('span', { class: 'num' }, `${money(Math.abs(c.line_discount_fils + c.invoice_discount_fils))}`))
        : h('span', {}, 'منها ضريبة ', h('span', { class: 'num' }, money(c.tax_fils))));
    const got = toFils(t.received);
    change.textContent = got && got >= c.total_fils ? money(got - c.total_fils) : '—';
    return c;
  }

  function drawTabs() {
    setChildren(tabBar, 
      ...tabs.map((t, i) => h('button', {
        class: 'pos-tab', role: 'tab', 'aria-selected': String(i === activeTab),
        onclick: () => { activeTab = i; draw(); },
      }, t.name || (t.name = `فاتورة ${tabCounter++}`), t.lines.length ? ` (${t.lines.length})` : '')),
      h('button', { class: 'btn small', title: 'فاتورة جديدة لزبون آخر', onclick: openTab }, '+ فاتورة', h('kbd', {}, 'Alt+N')),
      tabs.length > 1 ? h('button', { class: 'btn small danger', onclick: closeTab }, 'إغلاق الفاتورة') : null);
  }

  function drawLines() {
    const t = tab();
    if (!t.lines.length) {
      setChildren(tableWrap,
        lastSaved ? h('div', { class: 'saved-card', role: 'status' },
          h('div', { class: 'tick big', 'aria-hidden': 'true' }, '✓'),
          h('h2', {}, lastSaved.edited ? 'عُدّلت الفاتورة ' : 'حُفظت الفاتورة ', h('span', { class: 'num' }, lastSaved.doc.number)),
          h('div', { class: 'saved-facts' },
            h('div', {}, h('small', {}, 'المبلغ'), h('b', { class: 'num' }, money(lastSaved.doc.total_fils))),
            h('div', {}, h('small', {}, 'الدفع'), h('b', {}, lastSaved.doc.payments.map((p) => PAY_LABEL[p.method]).join(' + '))),
            lastSaved.change ? h('div', {}, h('small', {}, 'الباقي للزبون'), h('b', { class: 'num' }, money(lastSaved.change))) : null,
            h('div', {}, h('small', {}, 'المواد'), h('b', { class: 'num' }, lastSaved.doc.lines.length))),
          lastSaved.doc.offline ? h('p', { class: 'ai-summary warn', style: 'margin:10px 0 0' }, 'بيعت بلا اتصال. محفوظة على هذا الجهاز وتُرحَّل تلقائياً وتأخذ رقمها عند عودة الإنترنت.') : null,
          h('div', { class: 'saved-actions' },
            h('button', { class: 'btn primary', onclick: () => printDocument(lastSaved.doc, 'thermal') }, 'طباعة الإيصال', h('kbd', {}, 'F8')),
            h('button', { class: 'btn', onclick: () => printDocument(lastSaved.doc, 'a4') }, 'طباعة A4'),
            lastSaved.doc.offline ? null : h('button', { class: 'btn', onclick: () => openDocument(lastSaved.doc.id) }, 'عرض الفاتورة'),
            window.__DEMO__ || lastSaved.doc.offline ? null : einvSubmitted(lastSaved.doc)
              ? h('span', { class: 'tag ok', style: 'align-self:center' }, 'معتمدة في الفوترة')
              : h('button', { class: 'btn', title: 'إرسال هذه الفاتورة إلى نظام الفوترة الوطني', onclick: async (e) => {
                  e.currentTarget.disabled = true;
                  const r = await sendToEinv(lastSaved.doc);
                  if (r?.ok) lastSaved.doc = await api.get(`/api/documents/${lastSaved.doc.id}`);
                  draw();
                } }, 'إرسال إلى الفوترة'))) : null,
        h('div', { class: 'pos-empty' }, h('h2', { style: 'font-size:17px;color:var(--ink)' }, lastSaved ? 'الفاتورة التالية' : 'الفاتورة فارغة'),
          h('p', {}, 'امسح باركود أول مادة. الكمية 0.002 تعني وحدتَي تجزئة، و1.002 علبة ووحدتين.')));
      return;
    }
    setChildren(tbody, ...t.lines.map((l) => {
      const qty = h('input', { type: 'text', inputMode: 'decimal', class: 'num ltr w-qty', value: l.qty, 'aria-label': 'الكمية', autocomplete: 'off' });
      const disc = h('input', { type: 'text', inputMode: 'decimal', class: 'num ltr w-pct', value: l.disc, placeholder: '0', 'aria-label': 'خصم السطر %', disabled: !l.item.is_discountable });
      const priceCell = h('td', { class: 'end num', style: 'white-space:nowrap' });
      const priceInfo = h('div', {});
      // السعر قابل للتعديل لمن له الصلاحية: يكتب سعر العلبة الجديد لهذه الفاتورة فقط، وبطاقة المادة لا تتغير.
      const price = can('price_edit')
        ? h('input', { type: 'text', inputMode: 'decimal', class: 'num ltr w-money', value: l.price ?? fromFils(listPrice(l)), 'aria-label': 'سعر العلبة', title: 'عدّل سعر العلبة لهذه الفاتورة (أقل أو أكثر)', autocomplete: 'off' })
        : null;
      if (price) {
        price.addEventListener('input', () => { l.price = price.value; drawUnit(); refreshTotals(); });
        price.addEventListener('blur', () => { if (!customPrice(l)) { l.price = undefined; price.value = fromFils(listPrice(l)); drawUnit(); } });
        price.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); picker.focus(); } });
        price.addEventListener('focus', () => price.select());
      }
      priceCell.append(price || h('span', { style: 'display:inline-block;padding-top:12px' }, money(listPrice(l))), priceInfo);
      const unitBox = h('div', { class: 'unit-toggle' });
      l.totalCell = h('td', { class: 'end num line-total' });
      const units = retailUnits(l.item);

      function drawUnit() {
        const q = parseSaleQty(l.qty);
        const fractional = q && q.units > 0;
        qty.classList.toggle('invalid', !q || (fractional && !units.length));
        if (fractional && units.length && !units.includes(l.unit)) l.unit = units[units.length - 1];
        setChildren(unitBox, fractional && units.length > 1
          ? h('div', { class: 'seg' }, ...units.map((u) => h('button', { type: 'button', 'aria-pressed': String(l.unit === u), onclick: () => { l.unit = u; drawUnit(); refreshTotals(); } }, UNIT_LABEL[u])))
          : fractional && units.length ? h('span', { class: 'tag info' }, `${q.units} ${UNIT_LABEL[l.unit]}`)
          : fractional ? h('span', { class: 'tag bad' }, 'لا تُباع بالتجزئة') : null);
        const custom = customPrice(l);
        if (price) price.classList.toggle('invalid', l.price !== undefined && l.price !== '' && !(toFils(l.price) > 0));
        setChildren(priceInfo,
          fractional && units.length ? h('div', { class: 'item-sub' }, `${UNIT_LABEL[l.unit]} ${money(unitPrice(l))}`) : null,
          custom ? h('div', {}, h('span', { class: `tag ${custom < listPrice(l) ? 'warn' : 'info'}`, title: `السعر الأصلي ${money(listPrice(l))}` }, `معدَّل · الأصلي ${money(listPrice(l))}`))
            : activeOffer(l.item) ? h('div', {}, h('span', { class: 'tag ok' }, 'عرض')) : null);
      }
      qty.addEventListener('input', () => { l.qty = qty.value; drawUnit(); refreshTotals(); });
      qty.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); picker.focus(); } });
      disc.addEventListener('input', () => { l.disc = disc.value; refreshTotals(); });
      drawUnit();

      return h('tr', {},
        h('td', {},
          h('div', { class: 'item-name ltr' }, l.item.name, l.item.is_controlled ? h('span', { class: 'tag warn', style: 'margin-inline-start:6px' }, 'مراقب') : null),
          h('div', { class: 'item-sub' }, h('span', { class: 'num' }, `انتهاء ${formatDate(l.lot.expiry)}  |  الرصيد ${l.lot.qty_text}`),
            l.item.scientific_name ? ` | ${l.item.scientific_name}` : '')),
        h('td', {}, qty, unitBox), priceCell, h('td', {}, disc), l.totalCell,
        h('td', {}, h('button', { class: 'btn small', type: 'button', title: 'كشف حركة المادة: مبيعاتها وتواريخ بيعها وباقي حركاتها', onclick: () => openMovements(l.item) }, 'الحركة')),
        h('td', {}, h('button', { class: 'x', type: 'button', 'aria-label': `حذف ${l.item.name}`, onclick: () => { t.lines = t.lines.filter((x) => x !== l); draw(); } }, '×')));
    }));
    setChildren(tableWrap, h('table', { class: 'lines' },
      h('thead', {}, h('tr', {}, h('th', {}, 'المادة'), h('th', {}, 'الكمية'), h('th', { class: 'end' }, 'السعر'), h('th', {}, 'خصم %'), h('th', { class: 'end' }, 'المجموع'), h('th', {}), h('th', {}))),
      tbody));
  }

  function draw() {
    const t = tab();
    crud.set('delete', { disabled: false, title: t.editDoc ? `حذف الفاتورة المحفوظة ${t.editDoc.number}`
      : t.lines.length ? 'حذف الفاتورة الحالية والبدء من جديد' : lastSaved ? `حذف آخر فاتورة محفوظة ${lastSaved.doc.number}` : 'حذف الفاتورة الحالية' });
    editingNote.hidden = !t.editDoc;
    editingNote.textContent = t.editDoc ? `تعديل الفاتورة ${t.editDoc.number}: عند الحفظ تحتفظ برقمها.` : '';
    discType.value = t.discountType;
    discValue.value = t.discountValue;
    party.value = t.party;
    received.value = t.received;
    drawTabs();
    drawLines();
    refreshTotals();
    picker.focus();
  }

  function openTab() {
    tabs.push(newTab());
    activeTab = tabs.length - 1;
    draw();
    toast('فُتحت فاتورة جديدة. الفاتورة السابقة معلّقة وتبقى في أعلى الشاشة.', 'info');
  }
  function closeTab() {
    const closed = tab();
    tabs.splice(activeTab, 1);
    activeTab = Math.max(0, activeTab - 1);
    draw();
    toast(closed.lines.length ? `أُغلقت ${closed.name} بدون حفظ (${closed.lines.length} مادة).` : `أُغلقت ${closed.name}.`, closed.lines.length ? 'warning' : 'info');
  }

  // حوار اختيار: تشغيلة عند تعددها، أو بديل عند انعدام الرصيد.
  function chooser({ title, message, options, emptyLabel }) {
    return new Promise((resolve) => {
      const dialog = h('dialog', { class: 'ask', style: 'width:min(560px,94vw)' },
        h('h3', {}, title), message ? h('p', { class: 'muted' }, message) : null,
        options.length
          ? h('table', { class: 'mini' }, h('tbody', {}, ...options.map((o, i) => h('tr', {
              tabIndex: 0, style: 'cursor:pointer', onclick: () => dialog.close(String(i)),
              onkeydown: (e) => { if (e.key === 'Enter') dialog.close(String(i)); },
            }, ...o.cells))))
          : h('p', {}, emptyLabel),
        h('div', { class: 'actions' }, h('button', { class: 'btn', onclick: () => dialog.close('') }, 'إغلاق')));
      dialog.addEventListener('close', () => {
        dialog.remove();
        resolve(dialog.returnValue === '' ? null : options[Number(dialog.returnValue)]?.value ?? null);
      });
      document.body.append(dialog);
      dialog.showModal();
      dialog.querySelector('tr[tabindex]')?.focus();
    });
  }

  async function addItem(item) {
    if (!item.is_active) return toast(`«${item.name}» مادة موقوفة`, 'error');
    const now = todayIso();
    const valid = item.lots.filter((l) => !l.expiry || l.expiry >= now);
    if (!valid.length) {
      const reason = item.lots.length ? 'كل رصيدها منتهي الصلاحية ولا يُباع.' : 'لا رصيد لهذه المادة.';
      const alternatives = item.alternatives.filter((a) => !a.excluded && a.is_active && a.qty_base > 0);
      const picked = await chooser({
        title: item.name, message: `${reason} ${alternatives.length ? 'بدائل متوفرة:' : ''}`,
        emptyLabel: item.scientific_id ? 'لا بدائل متوفرة بنفس الاسم العلمي.' : 'لم يُحدَّد اسم علمي لهذه المادة، فلا بدائل تلقائية.',
        options: alternatives.map((a) => ({ value: a.id, cells: [h('td', { class: 'ltr' }, a.name), h('td', { class: 'end num' }, `رصيد ${a.stock_text}`), h('td', { class: 'end num' }, h('b', {}, money(a.sale_fils)))] })),
      });
      if (picked) {
        try {
          addItem(await api.get(`/api/items/${picked}`));
        } catch (err) {
          toast(err.message, 'error');
        }
      } else picker.focus();
      return;
    }
    let lot = valid[0];
    // قُرئ رمز العبوة (DataMatrix/QR): تُباع التشغيلة التي تاريخ انتهائها هو المطبوع على العبوة.
    const scan = item.scan;
    const scanned = scan?.expiry ? valid.find((l) => l.expiry === scan.expiry) || valid.find((l) => l.expiry && l.expiry.slice(0, 7) === scan.expiry.slice(0, 7)) : null;
    if (scan) {
      const info = scanSummary(scan);
      if (scan.expiry && scan.expiry < now) toast(`تنبيه: العبوة المقروءة منتهية الصلاحية. ${info}`, 'error');
      else if (scan.expiry && !scanned) toast(`${info}. لا تشغيلة في الرصيد بهذا التاريخ، فاختر التشغيلة يدوياً وراجع الرصيد.`, 'warning');
      else if (info) toast(info, 'info');
    }
    if (scanned) lot = scanned;
    else if (valid.length > 1) {
      lot = await chooser({
        title: item.name, message: 'للمادة أكثر من تشغيلة. الأولى أقربها انتهاءً.',
        options: valid.map((l) => ({ value: l, cells: [h('td', { class: 'num' }, `انتهاء ${formatDate(l.expiry)}`), h('td', { class: 'end num' }, `رصيد ${l.qty_text}`), h('td', { class: 'end num' }, h('b', {}, money(l.sale_fils)))] })),
      });
      if (!lot) return picker.focus();
    }
    const t = tab();
    const existing = t.lines.find((l) => l.item.id === item.id && l.lot.id === lot.id);
    if (existing) {
      const q = parseSaleQty(existing.qty) || { boxes: 0, units: 0 };
      existing.qty = q.units ? (q.boxes + 1 + q.units / 1000).toFixed(3) : String(q.boxes + 1);
    } else {
      const units = retailUnits(item);
      t.lines.push({ item, lot, qty: '1', unit: units[units.length - 1] || null, disc: '' });
    }
    // تنبيه قرب الانتهاء: أقل من 90 يوماً.
    if (lot.expiry && lot.expiry <= new Date(Date.now() + 90 * 86400000).toISOString().slice(0, 10)) {
      toast(`«${item.name}» تنتهي في ${formatDate(lot.expiry)}.`, 'warning');
    }
    if (item.is_controlled) toast(`«${item.name}» دواء مراقب. تأكد من الوصفة قبل الصرف.`, 'warning');
    draw();
  }

  // forced: دفعات ومعلومات تأمين جاهزة (من نافذة التأمين).
  async function pay(method, forced = null) {
    const t = tab();
    if (!t.lines.length) return toast('الفاتورة فارغة. أضف مادة أولاً.', 'error');
    const c = refreshTotals();
    let payments = forced ? forced.payments : [{ method, amount_fils: c.total_fils }];
    if (method === 'split') {
      const result = await splitDialog(c.total_fils);
      if (!result) return;
      payments = result;
    }
    try {
      const doc = await api.post('/api/sales', {
        account_password: forced?.accountPassword,
        insurance_sale: forced?.insuranceSale,
        replace_id: t.editDoc?.id, party_name: forced?.party || t.party, discount: discount(), payments, insurance: forced?.insurance || (t.patient ? { patient_id: t.patient.id } : undefined), redeem_points: t.redeem || undefined,
        lines: t.lines.map((l) => ({ item_id: l.item.id, lot_id: l.lot.id, qty: l.qty, unit: l.unit, discount_pct: Number(l.disc) || 0, ...(customPrice(l) ? { price_fils: customPrice(l) } : {}) })),
      });
      const got = toFils(t.received);
      lastSaved = { doc, change: got > doc.total_fils && payments.some((p) => p.method === 'cash') ? got - doc.total_fils : 0 };
      toast(t.editDoc ? `عُدّلت الفاتورة ${doc.number} وأصبحت قيمتها ${money(doc.total_fils)}` : `حُفظت الفاتورة ${doc.number} بقيمة ${money(doc.total_fils)}`);
      lastSaved.edited = !!t.editDoc;
      recordLocalSale(doc);
      documentsChanged();
      for (const name of doc.controlled_items || []) toast(`«${name}» دواء مراقب: سجّل بيانات الوصفة.`, 'warning');
      tabs.splice(activeTab, 1);
      if (!tabs.length) tabs.push(newTab());
      activeTab = Math.min(activeTab, tabs.length - 1);
      draw();
      loadToday();
    } catch (err) {
      // حساب ذمم له كلمة سر: تُطلب ثم يُعاد الحفظ بها.
      if (err.field === 'account_password') {
        return promptDialog({ title: 'كلمة سر الحساب', label: err.message, value: '', saveLabel: 'متابعة البيع', type: 'password',
          save: async (value) => { await pay(method, { ...(forced || {}), payments, accountPassword: value }); } });
      }
      toast(err.message, 'error');
    }
  }

  // اختيار مريض معرَّف: يُكتب اسمه على الفاتورة، يُطبَّق خصمه الثابت، وتدخل الفاتورة في سجله.
  function patientDialog() {
    const search = h('input', { type: 'search', placeholder: 'ابحث بالاسم أو الهاتف أو رقم البطاقة', autocomplete: 'off' });
    const results = h('div', {});
    let timer;
    let loyalty = { enabled: false };
    api.get('/api/loyalty/settings').then((s) => { loyalty = s; }).catch(() => {});
    const apply = (p, redeem) => {
      const t = tab();
      t.patient = p;
      t.party = p.name;
      t.redeem = redeem;
      if (redeem) { t.discountType = 'amount'; t.discountValue = fromFils(redeem * loyalty.value_fils); }
      else if (p.discount_pct > 0) { t.discountType = 'pct'; t.discountValue = String(p.discount_pct); }
      dialog.close();
      draw();
      toast(redeem ? `المريض ${p.name}: استُبدلت ${redeem} نقطة بخصم ${money(redeem * loyalty.value_fils)}.`
        : p.discount_pct > 0 ? `المريض ${p.name}: طُبّق خصمه الثابت ${p.discount_pct}%.` : `المريض ${p.name}: ستدخل الفاتورة في سجله.`, 'info');
    };
    const pick = (p) => {
      // له نقاط والولاء مفعّل: يُسأل هل يستبدلها.
      if (!loyalty.enabled || !(p.points > 0) || !loyalty.value_fils) return apply(p, 0);
      const total = refreshTotals().total_fils;
      const max = Math.min(p.points, Math.floor(total / loyalty.value_fils));
      const input = h('input', { type: 'number', min: 0, max, value: 0, class: 'num', style: 'width:110px' });
      setChildren(results,
        h('p', {}, h('b', {}, p.name), ` رصيده ${p.points} نقطة، وقيمة النقطة ${money(loyalty.value_fils)}. الحد الممكن استبداله في هذه الفاتورة ${max} نقطة.`),
        h('div', { class: 'rep-filters' }, h('label', {}, 'نقاط تُستبدل الآن: '), input,
          h('button', { class: 'btn primary', type: 'button', onclick: () => apply(p, Math.min(max, Math.max(0, Math.round(Number(input.value) || 0)))) }, 'متابعة'),
          h('button', { class: 'btn', type: 'button', onclick: () => apply(p, 0) }, 'بلا استبدال')));
    };
    const load = async () => {
      const rows = await api.get(`/api/patients?q=${encodeURIComponent(search.value.trim())}`).catch((err) => { toast(err.message, 'error'); return []; });
      setChildren(results, rows.length ? h('table', { class: 'mini' }, h('tbody', {}, ...rows.slice(0, 12).map((p) => h('tr', { tabIndex: 0, style: 'cursor:pointer', onclick: () => pick(p), onkeydown: (e) => { if (e.key === 'Enter') pick(p); } },
        h('td', {}, h('b', {}, p.name)), h('td', { class: 'num' }, p.phone || ''), h('td', {}, p.company_name || ''), h('td', { class: 'num' }, p.discount_pct ? `خصم ${p.discount_pct}%` : ''))))) : h('p', { class: 'muted' }, 'لا مرضى مطابقون. عرّف المريض من شاشة التأمين والمرضى.'));
    };
    search.oninput = () => { clearTimeout(timer); timer = setTimeout(load, 250); };
    const dialog = h('dialog', { class: 'ask', style: 'width:min(560px,95vw)' }, h('h3', {}, 'اختيار مريض'), search, results,
      h('div', { class: 'actions' },
        tab().patient ? h('button', { class: 'btn', type: 'button', onclick: () => { const t = tab(); t.patient = null; t.party = ''; if (t.redeem) { t.redeem = 0; t.discountValue = ''; } dialog.close(); draw(); } }, 'إزالة المريض من الفاتورة') : null,
        h('button', { class: 'btn', type: 'button', onclick: () => dialog.close() }, 'إغلاق')));
    dialog.addEventListener('close', () => dialog.remove());
    document.body.append(dialog);
    dialog.showModal();
    search.focus();
    load();
  }

  // بيع على حساب شركة تأمين: خصم الشركة على الفاتورة، المريض يدفع نسبة تحمّله بطريقته، والباقي ذمم على الشركة.
  async function insuranceDialog() {
    const t = tab();
    if (!t.lines.length) return toast('الفاتورة فارغة. أضف مادة أولاً.', 'error');
    let companies;
    let settings;
    try {
      [companies, settings] = await Promise.all([api.get('/api/insurance/companies'), api.get('/api/insurance/sale-settings')]);
      companies = companies.filter((c) => c.is_active);
    } catch (err) {
      return toast(err.message, 'error');
    }
    if (!companies.length) return toast('لا شركات تأمين معرَّفة. عرّفها من شاشة التأمين، أو انقل البيانات من Smart لتُنقل شركاته.', 'warning');
    // قيمة الفاتورة قبل خصم الشركة: بلا خصم فاتورة (خصم السطور يبقى).
    const before = { type: t.discountType, value: t.discountValue };
    t.discountType = 'pct';
    t.discountValue = '';
    const gross = refreshTotals().total_fils;
    const state = { share: 0, method: 'cash' };
    const company = h('select', {}, ...companies.map((c) => h('option', { value: c.id }, c.name)));
    const filter = h('input', { type: 'search', placeholder: 'ابحث عن الشركة', autocomplete: 'off' });
    filter.oninput = () => {
      const q = filter.value.trim().toLowerCase();
      setChildren(company, ...companies.filter((c) => !q || c.name.toLowerCase().includes(q)).map((c) => h('option', { value: c.id }, c.name)));
    };
    const patient = h('input', { type: 'text', placeholder: 'اسم المريض', autocomplete: 'off', value: t.party || '' });
    const approval = h('input', { type: 'text', class: 'ltr', placeholder: 'اختياري' });
    const custom = h('input', { type: 'text', inputMode: 'decimal', class: 'num ltr', placeholder: 'نسبة أخرى', style: 'width:110px' });
    // أو المبلغ الفعلي الذي أخذه الصيدلاني من المريض (يُقدَّم على النسبة إن كُتب).
    const actual = h('input', { type: 'text', inputMode: 'decimal', class: 'num ltr', placeholder: '0.000', 'aria-label': 'المبلغ المأخوذ من المريض', style: 'width:130px' });
    const actualFils = () => { const f = actual.value.trim() === '' ? null : toFils(actual.value); return Number.isInteger(f) && f >= 0 ? f : null; };
    const shares = h('div', { class: 'seg ins-seg' });
    const methods = h('div', { class: 'seg ins-seg' });
    const summary = h('div', { class: 'ins-sum' });
    const amounts = () => {
      const discount = Math.round((gross * settings.discount_pct) / 100);
      const patientPays = Math.min(gross - discount, actualFils() ?? Math.round((gross * state.share) / 100));
      return { discount, patientPays, company: gross - discount - patientPays };
    };
    const draw = () => {
      setChildren(shares, ...settings.shares.map((v) => h('button', { type: 'button', class: `btn ${state.share === v && !custom.value && actualFils() === null ? 'primary' : ''}`, onclick: () => { state.share = v; custom.value = ''; actual.value = ''; draw(); } }, `${v}%`)));
      setChildren(methods, ...[['cash', 'كاش'], ['card', 'فيزا'], ['cliq', 'كليك']].map(([v, label]) => h('button', { type: 'button', class: `btn ${state.method === v ? 'primary' : ''}`, onclick: () => { state.method = v; draw(); } }, label)));
      const a = amounts();
      const row = (label, value, cls = '') => h('div', { class: cls }, h('span', {}, label), h('b', { class: 'num' }, money(value)));
      setChildren(summary, row('قيمة الفاتورة', gross), row(`خصم شركة التأمين ${settings.discount_pct}%`, a.discount),
        row(actualFils() !== null ? 'يدفع المريض الآن (مبلغ مكتوب)' : `يدفع المريض الآن (${state.share}%)`, a.patientPays, 'pay'), row('ذمم على شركة التأمين', a.company, 'due'));
    };
    custom.oninput = () => { const v = Number(custom.value); if (Number.isFinite(v) && v >= 0 && v <= 100) { state.share = v; actual.value = ''; draw(); } };
    actual.oninput = () => { actual.classList.toggle('invalid', actual.value.trim() !== '' && actualFils() === null); draw(); };
    const restore = () => { t.discountType = before.type; t.discountValue = before.value; refreshTotals(); };
    let saved = false;
    const dialog = h('dialog', { class: 'ask', style: 'width:min(560px,96vw)' },
      h('h3', {}, 'بيع على حساب شركة تأمين'),
      h('div', { class: 'fields' },
        h('div', { class: 'field w12' }, h('label', {}, 'شركة التأمين'), companies.length > 8 ? filter : null, company),
        h('div', { class: 'field w8' }, h('label', {}, 'اسم المريض'), patient),
        h('div', { class: 'field w4' }, h('label', {}, 'رقم الموافقة أو النموذج'), approval),
        h('div', { class: 'field w12' }, h('label', {}, 'نسبة تحمّل المريض'), h('div', { style: 'display:flex;gap:8px;flex-wrap:wrap;align-items:center' }, shares, custom)),
        h('div', { class: 'field w12' }, h('label', {}, 'أو المبلغ المأخوذ فعلاً من المريض (دينار)'), h('div', { style: 'display:flex;gap:8px;align-items:center' }, actual, h('span', { class: 'muted' }, 'إن كتبته يُعتمد بدل النسبة، والباقي ذمم على الشركة.'))),
        h('div', { class: 'field w12' }, h('label', {}, 'طريقة دفع تحمّل المريض'), methods)),
      summary,
      h('div', { class: 'actions' },
        h('button', { class: 'btn primary', type: 'button', onclick: () => {
          if (!company.value) return toast('اختر شركة التأمين.', 'error');
          if (!patient.value.trim()) { patient.focus(); return toast('اكتب اسم المريض.', 'error'); }
          const chosen = companies.find((c) => c.id === Number(company.value));
          if (actual.value.trim() !== '' && actualFils() === null) { actual.focus(); return toast('المبلغ المأخوذ من المريض غير صحيح.', 'error'); }
          const a = amounts();
          if (actualFils() !== null && actualFils() > gross - a.discount) { actual.focus(); return toast(`المبلغ أكبر من قيمة الفاتورة بعد خصم الشركة (${money(gross - a.discount)}).`, 'error'); }
          saved = true;
          dialog.close();
          // الخصم يُعرض على الفاتورة كما سيحسبه الخادم، والدفعات تحمّل المريض ثم ذمم الشركة.
          t.discountType = 'pct';
          t.discountValue = settings.discount_pct ? String(settings.discount_pct) : '';
          refreshTotals();
          pay('credit', {
            payments: [{ method: state.method, amount_fils: a.patientPays }, { method: 'credit', amount_fils: a.company }].filter((p) => p.amount_fils > 0),
            party: chosen.name,
            insuranceSale: { company_id: chosen.id, patient_name: patient.value.trim(), share_pct: state.share, ...(actualFils() !== null ? { share_amount_fils: actualFils() } : {}), share_method: state.method, approval_no: approval.value.trim() },
          });
        } }, 'حفظ'),
        h('button', { class: 'btn', type: 'button', onclick: () => dialog.close() }, 'إلغاء')));
    dialog.addEventListener('close', () => { dialog.remove(); if (!saved) restore(); });
    document.body.append(dialog);
    dialog.showModal();
    draw();
    patient.focus();
  }

  function splitDialog(total) {
    return new Promise((resolve) => {
      const options = (selected) => ['cash', 'card', 'cliq', 'wallet', 'credit'].map((m) => h('option', { value: m, selected: m === selected }, PAY_LABEL[m]));
      const m1 = h('select', {}, ...options('cash'));
      const m2 = h('select', {}, ...options('card'));
      const a1 = h('input', { type: 'text', inputMode: 'decimal', class: 'num ltr', placeholder: '0.000' });
      const rest = h('b', { class: 'num' }, money(total));
      const error = h('div', { class: 'err' });
      a1.addEventListener('input', () => { rest.textContent = money(Math.max(0, total - (toFils(a1.value) || 0))); });
      const form = h('form', {
        onsubmit: (e) => {
          e.preventDefault();
          const first = toFils(a1.value) || 0;
          if (first <= 0 || first >= total) { error.textContent = `اكتب مبلغاً أكبر من صفر وأقل من ${money(total)}`; return a1.focus(); }
          if (m1.value === m2.value) { error.textContent = 'اختر طريقتين مختلفتين'; return; }
          dialog.close();
          resolve([{ method: m1.value, amount_fils: first }, { method: m2.value, amount_fils: total - first }]);
        },
      },
        h('h3', {}, 'تقسيم الدفع'),
        h('p', { class: 'muted' }, 'قيمة الفاتورة ', h('b', { class: 'num' }, money(total))),
        h('div', { class: 'fields' },
          h('div', { class: 'field w6' }, h('label', {}, 'الطريقة الأولى'), m1), h('div', { class: 'field w6' }, h('label', {}, 'المبلغ'), a1),
          h('div', { class: 'field w6' }, h('label', {}, 'الطريقة الثانية'), m2), h('div', { class: 'field w6' }, h('div', { class: 'label' }, 'الباقي عليها'), rest)),
        error,
        h('div', { class: 'actions' }, h('button', { class: 'btn primary', type: 'submit' }, 'حفظ الفاتورة'),
          h('button', { class: 'btn', type: 'button', onclick: () => { dialog.close(); resolve(null); } }, 'تراجع')));
      const dialog = h('dialog', { class: 'ask' }, form);
      dialog.addEventListener('close', () => dialog.remove());
      dialog.addEventListener('cancel', () => resolve(null));
      document.body.append(dialog);
      dialog.showModal();
      a1.focus();
    });
  }

  // يحمّل فاتورة محفوظة في فاتورة مفتوحة جديدة لتعديلها. عند الحفظ تحتفظ برقمها.
  async function loadForEdit(doc) {
    try {
      const items = await Promise.all(doc.lines.map((l) => api.get(`/api/items/${l.item_id}`)));
      const t = newTab();
      t.name = `تعديل ${doc.number}`;
      t.editDoc = doc;
      t.party = doc.party_name || '';
      const d = doc.discount_json ? JSON.parse(doc.discount_json) : null;
      if (d) {
        t.discountType = d.type;
        t.discountValue = d.type === 'pct' ? String(d.value) : fromFils(d.value);
      }
      t.lines = doc.lines.map((l, i) => ({
        item: items[i],
        // التشغيلة الأصلية حتى لو أصبح رصيدها صفراً: التعديل يعيد كمية الفاتورة إليها أولاً.
        lot: items[i].lots.find((x) => x.id === l.lot_id) || { id: l.lot_id, expiry: l.expiry, sale_fils: l.price_fils, qty_text: '0' },
        qty: l.qty_text, unit: l.unit, disc: l.discount_pct ? String(l.discount_pct) : '', price: fromFils(l.price_fils),
      }));
      tabs.push(t);
      activeTab = tabs.length - 1;
      draw();
      toast(`حُمّلت الفاتورة ${doc.number} للتعديل. اضغط طريقة الدفع لحفظ التعديل.`, 'info');
    } catch (err) {
      toast(err.message, 'error');
    }
  }

  // تراجع: يلغي الفاتورة الحالية غير المحفوظة، أو يلغي التعديل ويبقي الفاتورة المحفوظة كما هي.
  async function cancelCurrent() {
    const t = tab();
    if (!t.lines.length && !t.editDoc) return toast('الفاتورة فارغة، لا شيء للتراجع عنه.', 'info');
    const ok = await confirmDialog({
      title: t.editDoc ? 'إلغاء التعديل' : 'إلغاء الفاتورة',
      message: t.editDoc ? `ستبقى الفاتورة ${t.editDoc.number} كما كانت قبل التعديل.` : `ستُحذف ${t.lines.length} مادة من الفاتورة ولن يُحفظ شيء.`,
      confirmLabel: t.editDoc ? 'إلغاء التعديل' : 'إلغاء الفاتورة', danger: true,
    });
    if (!ok) return;
    tabs.splice(activeTab, 1, newTab());
    draw();
    toast(t.editDoc ? `أُلغي تعديل ${t.editDoc.number}.` : 'أُلغيت الفاتورة ولم يُحفظ شيء.', 'info');
  }

  // حذف: الفاتورة غير المحفوظة تُمسح فوراً والشاشة جاهزة لفاتورة جديدة.
  // المحفوظة (قيد التعديل أو آخر فاتورة حُفظت) تُحذف بعد تأكيد لأن حذفها يعيد كمياتها إلى المخزون.
  async function deleteEdited() {
    const t = tab();
    if (!t.editDoc && t.lines.length) {
      tabs.splice(activeTab, 1, newTab());
      draw();
      return;
    }
    const doc = t.editDoc || lastSaved?.doc;
    if (!doc) return toast('الفاتورة فارغة. أضف المواد لبدء فاتورة جديدة.', 'info');
    const ok = await confirmDialog({
      title: `حذف الفاتورة ${doc.number}`, message: 'ستُعاد كمياتها إلى المخزون وتُلغى، ورقمها لا يُعاد استخدامه.', confirmLabel: 'حذف الفاتورة', danger: true,
    });
    if (!ok) return;
    try {
      await api.del(`/api/documents/${doc.id}`);
      if (lastSaved?.doc.id === doc.id) lastSaved = null;
      tabs.splice(activeTab, 1, newTab());
      draw();
      loadToday();
      documentsChanged();
    } catch (err) {
      toast(err.message, 'error');
    }
  }

  // مادة اختيرت من البحث السريع: تُحمَّل كاملة ثم تُضاف كما لو اختيرت من خانة المواد.
  // البحث السريع العام (F1) يضيف المادة المختارة إلى هذه الفاتورة ما دامت شاشة البيع مفتوحة.
  window.__salesAddFromSearch = (row) => addFromSearch(row);
  async function addFromSearch(row) {
    try { await addItem(await api.get(`/api/items/${row.id}`)); } catch (err) { toast(err.message, 'error'); }
  }
  const crud = crudToolbar({
    new: { title: 'فاتورة جديدة لزبون آخر', key: 'Alt+N', run: () => openTab() },
    edit: { title: 'فتح آخر فاتورة محفوظة: تنقّل بالأسهم ثم اضغط «تعديل»', run: () => openLastSale() },
    delete: { run: () => deleteEdited() },
    save: { title: 'حفظ الفاتورة نقداً. لطريقة دفع أخرى استخدم أزرار الدفع', key: 'F9', run: () => pay('cash') },
    cancel: { title: 'إلغاء الفاتورة الحالية أو إلغاء التعديل', run: () => cancelCurrent() },
  });
  const editingNote = h('span', { class: 'editing-note', hidden: true });

  // يفتح آخر فاتورة بيع محفوظة، ومنها التنقل بالأسهم بين الفواتير.
  async function openLastSale() {
    try {
      const { rows } = await api.get('/api/documents?type=sale&limit=1');
      if (!rows.length) return toast('لا فواتير بيع محفوظة بعد.', 'info');
      openDocument(rows[0].id);
    } catch (err) {
      toast(err.message, 'error');
    }
  }

  async function loadToday() {
    try {
      const t = await api.get('/api/sales/today');
      const by = Object.fromEntries(t.methods.map((m) => [m.method, m.amount_fils]));
      // كل مستخدم يرى مبيعاته هو في يوم العمل (يبدأ 7 صباحاً ويُصفَّر في اليوم التالي). المدير يرى المجموع، وبالتأشير تفصيل كل مستخدم.
      const amounts = (methods) => ['card', 'cash', 'credit', ...Object.keys(methods).filter((m) => !['card', 'cash', 'credit'].includes(m))];
      const tip = t.users?.length ? t.users.map((u) => `${u.user_name}: ${money(u.total_fils)} · ${u.count} فاتورة · ${amounts(u.methods).filter((m) => u.methods[m]).map((m) => `${PAY_LABEL[m]} ${money(u.methods[m])}`).join('، ')}`).join('\n') : '';
      setChildren(todayBox,
        h('span', { class: 'tag info', title: 'الصباحية 7 ص - 4 م · المسائية 4 م - 1 بعد منتصف الليل' }, t.shift === 'morning' ? 'الوردية الصباحية' : 'الوردية المسائية'),
        h('span', { title: tip }, t.mine ? 'مبيعاتي اليوم ' : 'مبيعات اليوم (الكل) ', h('b', { class: 'num' }, money(t.total_fils))),
        h('span', {}, 'الفواتير ', h('b', { class: 'num' }, t.count)),
        ...amounts(by).map((m) => h('span', {}, `${PAY_LABEL[m]} `, h('b', { class: 'num' }, money(by[m] || 0)))),
        t.commission_fils ? h('span', { title: 'عمولة بيع المواد قريبة الانتهاء والمواد والحسابات التي عليها عمولة' }, t.mine ? 'عمولتي اليوم ' : 'عمولات اليوم ', h('b', { class: 'num' }, money(t.commission_fils))) : null,
        t.users?.length > 1 ? h('button', { class: 'btn small', type: 'button', onclick: () => {
          const dialog = h('dialog', { class: 'dialog' });
          dialog.append(h('h3', {}, `مبيعات اليوم لكل مستخدم · ${formatDate(t.date)}`),
            h('table', {}, h('thead', {}, h('tr', {}, h('th', {}, 'المستخدم'), h('th', {}, 'الفواتير'), h('th', {}, 'بطاقة'), h('th', {}, 'نقدي'), h('th', {}, 'ذمم'), h('th', {}, 'أخرى'), h('th', {}, 'المجموع'), h('th', {}, 'العمولة'))),
              h('tbody', {}, ...t.users.map((u) => h('tr', {}, h('td', {}, h('b', {}, u.user_name)), h('td', { class: 'num' }, u.count),
                h('td', { class: 'num' }, money(u.methods.card || 0)), h('td', { class: 'num' }, money(u.methods.cash || 0)), h('td', { class: 'num' }, money(u.methods.credit || 0)),
                h('td', { class: 'num' }, money(Object.entries(u.methods).filter(([m]) => !['card', 'cash', 'credit'].includes(m)).reduce((n, [, v]) => n + v, 0))),
                h('td', { class: 'num' }, h('b', {}, money(u.total_fils))), h('td', { class: 'num' }, money(u.commission_fils || 0)))))),
            h('div', { class: 'actions', style: 'margin-top:12px' }, h('button', { class: 'btn', type: 'button', onclick: () => dialog.close() }, 'إغلاق')));
          dialog.addEventListener('close', () => dialog.remove());
          document.body.append(dialog); dialog.showModal();
        } }, 'لكل مستخدم') : null);
    } catch (err) {
      toast(err.message, 'error');
    }
  }

  discType.addEventListener('change', () => { tab().discountType = discType.value; refreshTotals(); });
  discValue.addEventListener('input', () => { tab().discountValue = discValue.value; refreshTotals(); });
  party.addEventListener('input', () => { tab().party = party.value; });
  received.addEventListener('input', () => { tab().received = received.value; refreshTotals(); });

  function onKey(e) {
    if (document.querySelector('dialog[open]')) return;
    if (document.getElementById('drawer-root').childElementCount) return;
    if (e.key === 'F2') { e.preventDefault(); picker.focus(); }
    else if (e.key === 'F3') { e.preventDefault(); openQuickSearch({ onItem: addFromSearch }); } // F1 هو الاختصار المعتمد في كل الشاشات، وF3 باقٍ هنا لمن اعتاده
    else if (e.key === 'F4') { e.preventDefault(); openCashSummary(); }
    else if (e.key === 'F6') { e.preventDefault(); checkInteractions(tab().lines.map((l) => l.item.id)); }
    else if (e.key === 'F7') { e.preventDefault(); openPriceCheck(); }
    else if (e.key === 'F8') { e.preventDefault(); if (lastSaved) printDocument(lastSaved.doc, 'thermal'); else toast('لا فاتورة محفوظة في هذه الجلسة لطباعتها.', 'info'); }
    else if (e.key === 'F9') { e.preventDefault(); pay('cash'); }
    else if (e.key === 'F10') { e.preventDefault(); pay('card'); }
    else if (e.altKey && e.key.toLowerCase() === 'n') { e.preventDefault(); openTab(); }
  }
  document.addEventListener('keydown', onKey);

  view.append(
    h('div', { class: 'page-head' }, h('h1', {}, 'البيع'), h('div', { class: 'spacer' }), todayBox,
      h('button', { class: 'btn small', title: 'يفحص المساعد الذكي تعارض الأدوية بين مواد هذه الفاتورة', onclick: () => checkInteractions(tab().lines.map((l) => l.item.id)) }, 'فحص التعارض', h('kbd', {}, 'F6')),
      h('button', { class: 'btn small', title: 'عرض السعر والرصيد والبدائل بلا إنشاء فاتورة', onclick: openPriceCheck }, 'فحص سعر', h('kbd', {}, 'F7')),
      h('button', { class: 'btn small', title: 'عرض آخر فاتورة بيع والتنقل بين الفواتير بالأسهم', onclick: openLastSale }, 'آخر فاتورة')),
    h('div', { class: 'crud-bar' }, crud.el,
      h('button', { class: 'btn', type: 'button', title: 'بحث عن مادة أو فاتورة بأي حقل', onclick: () => openQuickSearch({ onItem: addFromSearch }) }, 'بحث سريع', h('kbd', {}, 'F1')),
      h('button', { class: 'btn', type: 'button', title: 'ملخص حركات الصندوق للوردية: نقدي وذمم وبطاقة وكليك', onclick: () => openCashSummary() }, 'ملخص الصندوق', h('kbd', {}, 'F4')),
      h('button', { class: 'btn', type: 'button', title: 'كشف حركة مادة: ابحث عن المادة ثم اضغط اسمها لترى مبيعاتها وتواريخها وباقي حركاتها', onclick: () => openQuickSearch({ onItem: (row) => openMovements(row), title: 'حركة مادة: ابحث ثم اضغط اسم المادة' }) }, 'حركة مادة'),
      editingNote),
    tabBar,
    h('div', { class: 'pos' },
      h('div', {}, h('div', { style: 'margin-bottom:10px' }, picker.el), tableWrap),
      h('aside', { class: 'pos-side' },
        h('div', { class: 'pos-total' }, h('small', {}, 'المطلوب من الزبون'), totalAmount, totalSub),
        h('div', { class: 'card', style: 'margin:0' },
          h('div', { class: 'with-add' }, discType, discValue),
          h('div', { class: 'with-add', style: 'margin-top:8px;align-items:center' }, received, h('span', { class: 'muted', style: 'white-space:nowrap' }, 'الباقي'), change),
          h('div', { class: 'with-add', style: 'margin-top:8px' }, party, h('button', { class: 'btn small', type: 'button', title: 'اختيار مريض معرَّف: خصمه الثابت وسجل مشترياته', onclick: patientDialog }, 'مريض'))),
        h('div', { class: 'pay-grid' },
          h('button', { class: 'btn primary', onclick: () => pay('cash') }, 'نقدي', h('kbd', {}, 'F9')),
          h('button', { class: 'btn primary', onclick: () => pay('card') }, 'بطاقة', h('kbd', {}, 'F10')),
          h('button', { class: 'btn', onclick: () => pay('cliq') }, 'CLIQ'),
          h('button', { class: 'btn', onclick: () => pay('wallet') }, 'محفظة'),
          h('button', { class: 'btn', onclick: () => pay('credit') }, 'ذمم'),
          h('button', { class: 'btn', title: 'المريض يدفع نسبة تحمّله (كاش أو فيزا أو كليك) والباقي ذمم على شركة التأمين بعد خصمها', onclick: insuranceDialog }, 'تأمين'),
          h('button', { class: 'btn', onclick: () => pay('split') }, 'تقسيم الدفع')))));

  // طلب تعديل قادم من عرض المستند.
  const onEditRequest = () => {
    const doc = takeEdit(['sale']);
    if (doc) loadForEdit(doc);
  };
  window.addEventListener('edit-document', onEditRequest);

  draw();
  loadToday();
  onEditRequest();
  return () => {
    window.removeEventListener('edit-document', onEditRequest);
    document.removeEventListener('keydown', onKey);
  };
}
