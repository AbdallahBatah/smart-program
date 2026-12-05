import { openItemCard } from './item-card.js';
import { can } from '../auth-ui.js';
import { scanSummary } from '../gs1.js';
import { api, lookups, refreshLookups } from '../api.js';
import { h, money, toast, confirmDialog, promptDialog, setChildren, crudToolbar } from '../ui.js';
import { takeEdit } from '../edit-bus.js';
import { readSupplierInvoice } from '../ai-tools.js';
import { toFils, fromFils, suggestSalePrice, bonusEffectivePct } from '../pricing.js';
import { calcPurchase, parseSaleQty } from '../docs-calc.js';
import { itemPicker } from '../item-picker.js';
import { documentList, openDocument } from './documents.js';

const todayIso = () => new Date().toISOString().slice(0, 10);

export async function purchasesPage(view) {
  let cleanupEditor = null;

  function showList() {
    cleanupEditor?.();
    cleanupEditor = null;
    setChildren(view, 
      h('div', { class: 'page-head' },
        h('h1', {}, 'المشتريات'),
        h('div', { class: 'spacer' }),
        h('button', { class: 'btn', title: 'صوّر فاتورة المورد ليقرأها المساعد الذكي ويجهّزها للإدخال', onclick: async () => {
          const scan = await readSupplierInvoice();
          if (scan) showEditor('purchase', null, scan);
        } }, 'قراءة فاتورة بالصورة'),
        h('button', { class: 'btn', onclick: () => showEditor('stock_in') }, 'سند إدخال', h('kbd', {}, 'F3'))),
      h('div', { class: 'crud-bar' },
        crudToolbar({
          new: { title: 'فاتورة مشتريات جديدة', key: 'F2', run: () => showEditor('purchase') },
          edit: { disabled: true, title: 'افتح فاتورة من القائمة ثم اضغط «تعديل»' },
          delete: { disabled: true, title: 'افتح فاتورة من القائمة ثم اضغط «حذف»' },
        }).el,
        h('span', { class: 'muted' }, 'اضغط على أي فاتورة لفتحها، ومنها التعديل والحذف والطباعة.')));
    documentList(view, { types: [['purchase', 'فاتورة مشتريات'], ['stock_in', 'سند إدخال']] });
  }

  // editDoc: مستند محفوظ يُحمَّل للتعديل ويحتفظ برقمه عند الحفظ.
  // scan: فاتورة قرأها المساعد الذكي من صورة، تُحمَّل للمراجعة ثم الحفظ.
  async function showEditor(initialType, editDoc = null, scan = null) {
    cleanupEditor?.();
    let type = editDoc ? editDoc.type : initialType;
    let lines = [];
    const roundStep = lookups.settings.price_round_fils || 10;

    // الرأس
    const supplierList = h('datalist', { id: 'purchase-suppliers' });
    const fillSuppliers = () => setChildren(supplierList, ...lookups.suppliers.filter((s) => s.is_active).map((s) => h('option', { value: s.name })));
    fillSuppliers();
    const supplier = h('input', { type: 'text', list: 'purchase-suppliers', placeholder: 'اكتب للبحث', autocomplete: 'off' });
    const supplierId = () => {
      const text = supplier.value.trim().toLowerCase();
      if (!text) return null;
      return lookups.suppliers.find((s) => s.name.toLowerCase() === text)?.id;
    };
    const addSupplier = h('button', {
      class: 'btn', type: 'button', title: 'مورد جديد', 'aria-label': 'مورد جديد',
      onclick: async () => {
        const created = await promptDialog({ title: 'مورد جديد', label: 'اسم المورد', value: supplier.value.trim(), saveLabel: 'إضافة', save: (name) => api.post('/api/suppliers', { name }) });
        if (!created) return;
        await refreshLookups();
        fillSuppliers();
        supplier.value = created.name;
      },
    }, '+');
    const refNo = h('input', { type: 'text', class: 'ltr num', autocomplete: 'off' });
    const docDate = h('input', { type: 'date', value: todayIso() });
    const dueDays = h('input', { type: 'number', class: 'num ltr', min: '0', step: '1', placeholder: '0' });
    const notes = h('input', { type: 'text' });

    const seg = (options, getValue, setValue) => {
      const el = h('div', { class: 'seg', role: 'group' });
      const draw = () => setChildren(el, ...options.map(([value, label]) =>
        h('button', { type: 'button', 'aria-pressed': String(getValue() === value), onclick: () => { setValue(value); draw(); } }, label)));
      draw();
      return el;
    };
    let payMode = 'cash';
    let stockInKind = 'purchase';
    let lineKind = 'bonus'; // نوع خصم السطور الافتراضي كما في البرنامج القديم

    const headFields = h('div', { class: 'doc-head' });
    const fieldBox = (label, control, width, name, required) => h('div', { class: `field ${width}`, dataset: name ? { field: name } : {} },
      h('label', {}, label, required ? h('span', { class: 'req' }, ' *') : null), control, h('div', { class: 'err' }));

    function drawHead() {
      const isPurchase = type === 'purchase';
      setChildren(headFields, 
        fieldBox(stockInKind === 'loan' && !isPurchase ? 'الصيدلية المُعيرة' : 'المورد', h('div', { class: 'with-add' }, supplier, supplierList, addSupplier), 'w6', 'supplier_id', isPurchase || stockInKind === 'loan'),
        fieldBox(isPurchase ? 'رقم فاتورة المورد' : 'رقم المرجع', refNo, 'w3', 'ref_no', isPurchase),
        fieldBox('التاريخ', docDate, 'w3', 'doc_date', true),
        isPurchase ? null : h('div', { class: 'field w3' }, h('div', { class: 'label' }, 'نوع السند'),
          seg([['purchase', 'شراء'], ['loan', 'إعارة']], () => stockInKind, (v) => { stockInKind = v; drawHead(); })),
        stockInKind === 'loan' && !isPurchase ? null : h('div', { class: 'field w3' }, h('div', { class: 'label' }, 'الدفع'),
          seg([['cash', 'نقدي'], ['credit', 'ذمم']], () => payMode, (v) => { payMode = v; drawHead(); })),
        payMode === 'credit' && !(stockInKind === 'loan' && !isPurchase) ? fieldBox('السداد بعد (يوم)', dueDays, 'w2') : null,
        h('div', { class: 'field w3' }, h('div', { class: 'label' }, 'خصم السطور'),
          seg([['bonus', 'بونص'], ['plain', 'عادي']], () => lineKind, (v) => { lineKind = v; lines.forEach((l) => (l.kind = v)); recalc(); })),
        fieldBox('ملاحظات', notes, 'w6'));
      title.textContent = editDoc ? `تعديل ${editDoc.number}` : isPurchase ? 'فاتورة مشتريات جديدة' : 'سند إدخال جديد';
      taxNote.textContent = isPurchase ? '' : 'سند الإدخال غير ضريبي: لا تُحسب عليه ضريبة.';
    }

    // السطور
    const tbody = h('tbody');
    const emptyRow = h('tr', {}, h('td', { colSpan: 10, class: 'muted', style: 'padding:22px 8px;text-align:center' }, 'امسح باركود المادة أو ابحث باسمها لإضافتها إلى الفاتورة.'));
    const picker = itemPicker({ placeholder: 'امسح الباركود أو اكتب اسم المادة ثم Enter', onPick: addLine });

    function addLine(item, preset = null) {
      if (item.scan) toast(`قُرئ رمز العبوة: ${scanSummary(item.scan) || 'رقم المنتج فقط'}${item.scan.expiry ? '. عُبّئ تاريخ الانتهاء في السطر.' : ''}`, 'info');
      const tax = lookups.taxes.find((t) => t.id === item.tax_id);
      const line = {
        item, tax, qty: '1', bonus: '', cost: item.cost_fils ? fromFils(item.cost_fils) : '', disc: '', kind: lineKind,
        sale: fromFils(item.sale_fils), saleManual: false, expiry: item.scan?.expiry || '', ...(preset || {}),
      };
      const input = (value, cls, attrs = {}) => h('input', { type: 'text', inputMode: 'decimal', class: `num ltr ${cls}`, value, autocomplete: 'off', ...attrs });
      const qty = input(line.qty, 'w-qty', { 'aria-label': 'الكمية' });
      const bonus = input(line.bonus, 'w-qty', { 'aria-label': 'البونص', placeholder: '0' });
      const cost = input(line.cost, 'w-money', { 'aria-label': 'سعر الشراء', placeholder: '0.000' });
      const disc = input(line.disc, 'w-pct', { 'aria-label': 'نسبة الخصم', placeholder: '0' });
      const sale = input(line.sale, 'w-money', { 'aria-label': 'سعر البيع' });
      const expiry = h('input', { type: 'date', class: 'w-date', 'aria-label': 'تاريخ الانتهاء', disabled: !item.has_expiry && !line.expiry, value: line.expiry });
      // الضريبة قابلة للتعديل في فاتورة المشتريات، وتُحفظ على بطاقة المادة حسب آخر فاتورة. سند الإدخال غير ضريبي.
      const taxSel = h('select', { class: 'w-tax', 'aria-label': 'الضريبة', disabled: type !== 'purchase', title: type === 'purchase' ? 'تغيير الضريبة هنا يغيّر ضريبة المادة في بطاقتها' : 'سند الإدخال غير ضريبي' },
        ...lookups.taxes.map((t) => h('option', { value: t.id, selected: t.id === line.tax?.id }, `${t.rate_pct}%`)));
      taxSel.addEventListener('change', () => {
        line.tax = lookups.taxes.find((t) => t.id === Number(taxSel.value)) || line.tax;
        if (!line.saleManual) { const s = suggestSalePrice(toFils(cost.value) || 0, line.tax, roundStep); if (s) { line.sale = fromFils(s); sale.value = line.sale; } }
        recalc();
      });
      const total = h('td', { class: 'end num line-total' });
      const hint = h('div', { class: 'item-sub' });
      line.cells = { total, hint, sale };

      qty.addEventListener('input', () => { line.qty = qty.value; recalc(); });
      bonus.addEventListener('input', () => { line.bonus = bonus.value; recalc(); });
      disc.addEventListener('input', () => { line.disc = disc.value; recalc(); });
      expiry.addEventListener('change', () => { line.expiry = expiry.value; });
      sale.addEventListener('input', () => { line.sale = sale.value; line.saleManual = true; recalc(); });
      cost.addEventListener('input', () => {
        line.cost = cost.value;
        // يقترح سعر البيع من قاعدة فئة الضريبة ما دام المستخدم لم يكتبه بنفسه.
        if (!line.saleManual) {
          const suggested = suggestSalePrice(toFils(cost.value) || 0, line.tax, roundStep);
          if (suggested) { line.sale = fromFils(suggested); sale.value = line.sale; }
        }
        recalc();
      });

      line.row = h('tr', {},
        h('td', {}, h('div', { class: 'item-name ltr' }, item.name), hint),
        h('td', {}, expiry), h('td', {}, qty), h('td', {}, bonus), h('td', {}, cost), h('td', {}, disc), h('td', {}, taxSel), h('td', {}, sale), total,
        h('td', {}, h('button', { class: 'x', type: 'button', 'aria-label': `حذف ${item.name}`, onclick: () => { lines = lines.filter((l) => l !== line); line.row.remove(); recalc(); } }, '×')));
      lines.push(line);
      emptyRow.remove();
      tbody.append(line.row);
      recalc();
      if (!preset) (line.cost ? qty : cost).select();
    }

    // الإجماليات
    const discValue = h('input', { type: 'text', inputMode: 'decimal', class: 'num ltr', placeholder: '0', 'aria-label': 'خصم الفاتورة' });
    const discType = h('select', { 'aria-label': 'نوع خصم الفاتورة' },
      h('option', { value: 'pct:bonus' }, '% بونص'), h('option', { value: 'pct:plain' }, '% عادي'), h('option', { value: 'amount' }, 'مبلغ'));
    const totalsBox = h('div', { class: 'totals' });
    const taxNote = h('div', { class: 'muted', style: 'font-size:12.5px' });

    function invoiceDiscount() {
      const value = Number(discValue.value);
      if (!value) return null;
      if (discType.value === 'amount') return { type: 'amount', value: toFils(discValue.value) };
      return { type: 'pct', value, kind: discType.value.split(':')[1] };
    }

    function payloadLines() {
      return lines.map((l) => {
        const perBox = Math.max(1, l.item.strips_per_box) * Math.max(1, l.item.pills_per_strip);
        const toBoxes = (text) => { const q = parseSaleQty(text); return q ? q.boxes + q.units / perBox : 0; };
        return {
          qty: toBoxes(l.qty), bonus: toBoxes(l.bonus), cost_fils: toFils(l.cost) || 0,
          discount_pct: Number(l.disc) || 0, discount_kind: l.kind, tax_pct: type === 'purchase' ? l.tax.rate_pct : 0,
        };
      });
    }

    function recalc() {
      const calc = calcPurchase({ lines: payloadLines(), discount: invoiceDiscount() });
      lines.forEach((l, i) => {
        const c = calc.lines[i];
        l.cells.total.textContent = money(c.total_fils);
        const parts = [`آخر شراء ${money(l.item.cost_fils)}`, `آخر بيع ${money(l.item.sale_fils)}`, `الرصيد ${l.item.stock_text}`];
        const newSale = toFils(l.sale);
        setChildren(l.cells.hint, h('span', { class: 'num' }, parts.join('  |  ')),
          newSale && newSale !== l.item.sale_fils ? h('span', { class: 'tag warn', style: 'margin-inline-start:6px' }, 'سعر بيع جديد') : null,
          Number(l.disc) > 0 && l.kind === 'bonus' ? h('span', { class: 'tag info', style: 'margin-inline-start:6px' }, `خصم فعلي ${bonusEffectivePct(Number(l.disc)).toFixed(1)}%`) : null);
        l.cells.sale.classList.toggle('invalid', !!newSale && c.unit_cost_fils > 0 && newSale < c.unit_cost_fils);
      });
      vals.gross.textContent = money(calc.gross_fils);
      vals.lineDisc.textContent = money(calc.line_discount_fils);
      vals.net.textContent = money(calc.net_fils);
      vals.tax.textContent = money(calc.tax_fils);
      vals.total.textContent = money(calc.total_fils);
    }
    // صندوق الإجماليات يُبنى مرة واحدة حتى لا يفقد حقل الخصم التركيز أثناء الكتابة.
    const vals = Object.fromEntries(['gross', 'lineDisc', 'net', 'tax', 'total'].map((k) => [k, h('b', { class: 'num' })]));
    const totalRow = (label, value, cls = '') => h('div', { class: `row ${cls}` }, h('span', {}, label), value);
    totalsBox.append(
      totalRow('المجموع', vals.gross),
      totalRow('خصم السطور', vals.lineDisc),
      totalRow('خصم الفاتورة', h('div', { class: 'inline' }, discValue, discType)),
      totalRow('الصافي', vals.net),
      totalRow('الضريبة', vals.tax),
      totalRow('النهائي', vals.total, 'grand'),
      taxNote);
    discValue.addEventListener('input', recalc);
    discType.addEventListener('change', recalc);

    function showError(field, message) {
      const holder = field && view.querySelector(`[data-field="${field}"]`);
      if (!holder) return toast(message, 'error');
      holder.querySelector('.err').textContent = message;
      holder.querySelector('input')?.classList.add('invalid');
      holder.querySelector('input')?.focus();
    }

    const saveBtn = h('button', { class: 'btn primary', type: 'button', onclick: save }, 'حفظ', h('kbd', {}, 'Ctrl+S'));
    async function save() {
      view.querySelectorAll('.err').forEach((e) => (e.textContent = ''));
      view.querySelectorAll('.doc-head .invalid').forEach((e) => e.classList.remove('invalid'));
      const sid = supplierId();
      if (sid === undefined) return showError('supplier_id', 'المورد غير معرّف. اختره من القائمة أو أضفه بزر +');
      if (!lines.length) return toast('أضف مادة واحدة على الأقل', 'error');
      saveBtn.disabled = true;
      try {
        const doc = await api.post('/api/purchases', {
          replace_id: editDoc?.id, type, supplier_id: sid, ref_no: refNo.value, doc_date: docDate.value, pay_mode: payMode, due_days: dueDays.value,
          stock_in_kind: stockInKind, notes: notes.value, discount: invoiceDiscount(),
          lines: lines.map((l) => ({
            item_id: l.item.id, qty: l.qty, bonus: l.bonus, cost_fils: toFils(l.cost) || 0, sale_fils: toFils(l.sale) || 0, tax_id: l.tax?.id,
            expiry: l.expiry, discount_pct: Number(l.disc) || 0, discount_kind: l.kind,
          })),
        });
        toast(editDoc ? `عُدّل السند ${doc.number}` : `حُفظ السند ${doc.number}`);
        showList();
        openDocument(doc.id, { saved: editDoc
          ? { title: `عُدّل السند ${doc.number}`, text: 'استُبدلت كميات السند القديمة بالجديدة في المخزون، واحتفظ السند برقمه.' }
          : { title: `حُفظ السند ${doc.number}`, text: 'دخلت الكميات إلى المخزون. سجّل رقم السند على فاتورة المورد.' } });
      } catch (err) {
        showError(err.field, err.message);
      } finally {
        saveBtn.disabled = false;
      }
    }

    async function cancel() {
      if (lines.length) {
        const ok = await confirmDialog({
          title: editDoc ? 'إلغاء التعديل' : 'إلغاء الفاتورة',
          message: editDoc ? `ستبقى الفاتورة ${editDoc.number} كما كانت قبل التعديل.` : 'ستفقد السطور التي أدخلتها ولم تُحفظ.',
          confirmLabel: editDoc ? 'إلغاء التعديل' : 'إلغاء الفاتورة', danger: true,
        });
        if (!ok) return false;
      }
      showList();
      toast(editDoc ? `أُلغي تعديل ${editDoc.number}.` : 'أُلغيت الفاتورة ولم يُحفظ شيء.', 'info');
      return true;
    }

    async function removeSaved() {
      const ok = await confirmDialog({
        title: `حذف ${editDoc.type_label} ${editDoc.number}`, message: 'سيُعكس أثر المستند على المخزون ويُلغى، ورقمه لا يُعاد استخدامه.',
        confirmLabel: 'حذف المستند', danger: true,
      });
      if (!ok) return;
      try {
        await api.del(`/api/documents/${editDoc.id}`);
        showEditor(editDoc.type);
      } catch (err) {
        toast(err.message, 'error');
      }
    }

    function onKey(e) {
      if (document.querySelector('dialog[open]') || document.getElementById('drawer-root').childElementCount) return;
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') { e.preventDefault(); save(); }
      else if (e.key === 'F4') { e.preventDefault(); picker.focus(); }
    }
    document.addEventListener('keydown', onKey);
    cleanupEditor = () => document.removeEventListener('keydown', onKey);

    const title = h('h1', {});
    tbody.append(emptyRow);
    setChildren(view, 
      h('div', { class: 'crud-bar' },
        crudToolbar({
          new: { title: 'بدء فاتورة جديدة', run: async () => { if (!lines.length || (await cancel())) showEditor(type); } },
          edit: { disabled: true, title: editDoc ? 'أنت تعدّل هذه الفاتورة الآن' : 'افتح فاتورة محفوظة من القائمة لتعديلها' },
          delete: editDoc ? { title: 'حذف هذه الفاتورة المحفوظة', run: removeSaved } : { title: 'حذف الفاتورة الحالية والبدء من جديد', run: () => showEditor(type) },
          save: { key: 'Ctrl+S', run: save },
          cancel: { title: editDoc ? 'إلغاء التعديل' : 'إلغاء الفاتورة', run: cancel },
        }).el,
        editDoc ? h('span', { class: 'editing-note' }, `تعديل ${editDoc.type_label} ${editDoc.number}: عند الحفظ يحتفظ برقمه.`) : null),
      h('div', { class: 'page-head' }, title, h('div', { class: 'spacer' }),
        editDoc ? null : h('div', { class: 'seg' },
          ...[['purchase', 'فاتورة مشتريات'], ['stock_in', 'سند إدخال']].map(([value, label]) =>
            h('button', { type: 'button', 'aria-pressed': String(type === value), onclick: (e) => {
              type = value;
              e.currentTarget.parentElement.querySelectorAll('button').forEach((b, i) => b.setAttribute('aria-pressed', String(['purchase', 'stock_in'][i] === type)));
              drawHead();
              recalc();
            } }, label)))),
      h('section', { class: 'card' }, headFields),
      h('section', { class: 'card' },
        h('div', { class: 'with-add', style: 'margin-bottom:10px' }, picker.el,
          // مادة غير معرَّفة أثناء إدخال الفاتورة: تُعرَّف بطاقتها هنا وتُضاف إلى الفاتورة مباشرة.
          can('items_edit') ? h('button', { class: 'btn', type: 'button', title: 'المادة غير موجودة؟ عرّف بطاقتها الآن وتُضاف إلى الفاتورة', onclick: () => {
            let added = false;
            openItemCard(null, { onSaved: async (saved) => {
              if (!saved?.id || added) return;
              added = true;
              try { addLine(await api.get(`/api/items/${saved.id}`)); toast(`عُرّفت المادة ${saved.name} وأُضيفت إلى الفاتورة.`); } catch (err) { toast(err.message, 'error'); }
            } });
          } }, 'تعريف مادة') : null),
        h('div', { style: 'overflow:auto' }, h('table', { class: 'lines' },
          h('thead', {}, h('tr', {},
            h('th', {}, 'المادة'), h('th', {}, 'الانتهاء'), h('th', {}, 'الكمية'), h('th', {}, 'بونص'), h('th', {}, 'سعر الشراء'), h('th', {}, 'الخصم %'),
            h('th', {}, 'الضريبة'), h('th', {}, 'سعر البيع'), h('th', { class: 'end' }, 'المجموع'), h('th', {}))),
          tbody))),
      h('div', { class: 'doc-foot' },
        h('div', { style: 'display:flex;gap:8px' }, saveBtn, h('button', { class: 'btn', type: 'button', onclick: cancel }, 'تراجع')),
        totalsBox));
    if (editDoc) {
      // تحميل المستند المحفوظ في المحرر.
      supplier.value = editDoc.supplier_name || '';
      refNo.value = editDoc.ref_no || '';
      docDate.value = editDoc.doc_date;
      notes.value = editDoc.notes || '';
      payMode = editDoc.pay_mode === 'credit' ? 'credit' : 'cash';
      stockInKind = editDoc.stock_in_kind || 'purchase';
      const d = editDoc.discount_json ? JSON.parse(editDoc.discount_json) : null;
      if (d) {
        discType.value = d.type === 'amount' ? 'amount' : `pct:${d.kind || 'bonus'}`;
        discValue.value = d.type === 'amount' ? fromFils(d.value) : String(d.value);
      }
      try {
        const items = await Promise.all(editDoc.lines.map((l) => api.get(`/api/items/${l.item_id}`)));
        editDoc.lines.forEach((l, i) => {
          const perBox = Math.max(1, items[i].strips_per_box) * Math.max(1, items[i].pills_per_strip);
          const bonusBoxes = Math.floor(l.bonus_base / perBox);
          const bonusUnits = l.bonus_base - bonusBoxes * perBox;
          addLine(items[i], {
            qty: l.qty_text, bonus: l.bonus_base ? (bonusUnits ? (bonusBoxes + bonusUnits / 1000).toFixed(3) : String(bonusBoxes)) : '',
            cost: fromFils(l.price_fils), disc: l.discount_pct ? String(l.discount_pct) : '', kind: l.discount_kind || 'bonus',
            sale: fromFils(l.sale_fils), saleManual: true, expiry: l.expiry || '',
            ...(editDoc.type === 'purchase' && lookups.taxes.some((t) => t.rate_pct === l.tax_pct) ? { tax: lookups.taxes.find((t) => t.rate_pct === l.tax_pct) } : {}),
          });
        });
      } catch (err) {
        toast(err.message, 'error');
      }
    }
    if (scan) {
      supplier.value = scan.supplier?.name || '';
      refNo.value = scan.ref_no || '';
      if (scan.date) docDate.value = scan.date;
      try {
        const items = await Promise.all(scan.lines.map((l) => api.get(`/api/items/${l.item_id}`)));
        scan.lines.forEach((l, i) => addLine(items[i], {
          qty: String(l.qty || 1), bonus: l.bonus ? String(l.bonus) : '', cost: l.cost ? l.cost.toFixed(3) : fromFils(items[i].cost_fils),
          disc: l.discount_pct ? String(l.discount_pct) : '', expiry: l.expiry || '',
          ...(l.sale ? { sale: l.sale.toFixed(3), saleManual: true } : {}),
        }));
        toast(`حُمّلت ${scan.lines.length} مادة من صورة الفاتورة. راجعها ثم احفظ.`, 'info');
      } catch (err) {
        toast(err.message, 'error');
      }
    }
    drawHead();
    recalc();
    supplier.focus();
  }

  function onKey(e) {
    if (cleanupEditor || document.querySelector('dialog[open]') || document.getElementById('drawer-root').childElementCount) return;
    if (e.key === 'F2') { e.preventDefault(); showEditor('purchase'); }
    else if (e.key === 'F3') { e.preventDefault(); showEditor('stock_in'); }
  }
  document.addEventListener('keydown', onKey);
  // طلب تعديل قادم من عرض المستند.
  const onEditRequest = () => {
    const doc = takeEdit(['purchase', 'stock_in']);
    if (doc) showEditor(doc.type, doc);
  };
  window.addEventListener('edit-document', onEditRequest);
  showList();
  onEditRequest();

  return () => {
    window.removeEventListener('edit-document', onEditRequest);
    document.removeEventListener('keydown', onKey);
    cleanupEditor?.();
    document.getElementById('drawer-root').replaceChildren();
  };
}
