// أدوات المخزون: دمج مادة مكررة في أخرى، وتعديل أسعار البيع بالجملة.
import { api, lookups } from './api.js';
import { h, money, toast, setChildren, confirmDialog } from './ui.js';
import { itemPicker } from './item-picker.js';

// دمج المادة الحالية في مادة أخرى يختارها المستخدم. تعيد true إن تم الدمج.
export function mergeItem(item) {
  return new Promise((resolve) => {
    let done = false;
    const picker = itemPicker({ placeholder: 'امسح باركود المادة الصحيحة أو اكتب اسمها', onPick: async (target) => {
      if (target.id === item.id) return toast('اختر مادة أخرى غير هذه المادة.', 'warning');
      const ok = await confirmDialog({
        title: 'تأكيد الدمج', confirmLabel: 'دمج المادتين', danger: true,
        message: `ستنتقل أرصدة وحركات وباركودات «${item.name}» إلى «${target.name}» ثم تُحذف الأولى. لا يمكن التراجع عن الدمج.`,
      });
      if (!ok) return;
      try {
        await api.post(`/api/items/${item.id}/merge`, { into_id: target.id });
        done = true;
        toast(`دُمجت «${item.name}» في «${target.name}».`);
        dialog.close();
      } catch (err) {
        toast(err.message, 'error');
      }
    } });
    const dialog = h('dialog', { class: 'ask', style: 'width:min(560px,94vw);overflow:visible' },
      h('h3', {}, `دمج «${item.name}» في مادة أخرى`),
      h('p', { class: 'muted' }, 'استخدمه للمادة المعرَّفة مرتين. اختر المادة التي ستبقى.'),
      picker.el,
      h('div', { class: 'actions' }, h('button', { class: 'btn', type: 'button', onclick: () => dialog.close() }, 'إغلاق')));
    dialog.addEventListener('close', () => { dialog.remove(); resolve(done); });
    document.body.append(dialog);
    dialog.showModal();
    picker.focus();
  });
}

// تعديل أسعار البيع بالجملة بنسبة، مع معاينة قبل التنفيذ. تعيد true إن نُفّذ.
export function openBulkPrice() {
  return new Promise((resolve) => {
    let done = false;
    const opt = (rows, all) => [h('option', { value: 0 }, all), ...rows.map((r) => h('option', { value: r.id }, r.name))];
    const supplier = h('select', {}, ...opt(lookups.suppliers, 'كل الموردين'));
    const category = h('select', {}, ...opt(lookups.categories, 'كل التصنيفات'));
    const tax = h('select', {}, ...opt(lookups.taxes.map((t) => ({ id: t.id, name: `ضريبة ${t.rate_pct}%` })), 'كل فئات الضريبة'));
    const pct = h('input', { type: 'text', inputMode: 'decimal', class: 'num ltr', placeholder: 'مثال: 5 أو -3', style: 'width:120px' });
    const out = h('div', { style: 'margin-top:10px' });
    const applyBtn = h('button', { class: 'btn primary', type: 'button', hidden: true }, 'تنفيذ التعديل');
    const body = (apply) => ({ supplier_id: Number(supplier.value), category_id: Number(category.value), tax_id: Number(tax.value), pct: Number(pct.value.replace(',', '.')), apply,
      all: !Number(supplier.value) && !Number(category.value) && !Number(tax.value) });
    const preview = async () => {
      applyBtn.hidden = true;
      try {
        const r = await api.post('/api/items/bulk-price', body(false));
        setChildren(out, h('p', {}, 'سيتغير سعر ', h('b', { class: 'num' }, r.count.toLocaleString('en')), ' مادة. أمثلة:'),
          h('table', { class: 'mini' }, h('tbody', {}, ...r.sample.map((s) => h('tr', {}, h('td', { class: 'ltr' }, s.name), h('td', { class: 'num' }, money(s.old_fils)), h('td', {}, '←'), h('td', { class: 'num' }, h('b', {}, money(s.new_fils))))))));
        applyBtn.hidden = !r.count;
      } catch (err) {
        setChildren(out, h('p', { class: 'ai-error' }, err.message));
      }
    };
    applyBtn.onclick = async () => {
      const ok = await confirmDialog({ title: 'تعديل الأسعار بالجملة', message: 'ستتغير أسعار البيع للمواد المعروضة وتشغيلاتها. يُسجَّل التعديل في سجل التعديلات.', confirmLabel: 'تنفيذ', danger: true });
      if (!ok) return;
      try {
        const r = await api.post('/api/items/bulk-price', body(true));
        done = true;
        toast(`عُدّل سعر ${r.count.toLocaleString('en')} مادة.`);
        dialog.close();
      } catch (err) {
        toast(err.message, 'error');
      }
    };
    const dialog = h('dialog', { class: 'ask', style: 'width:min(620px,95vw)' },
      h('h3', {}, 'تعديل أسعار البيع بالجملة'),
      h('p', { class: 'muted' }, 'اختر المواد ثم النسبة: الموجبة ترفع السعر والسالبة تخفضه. السعر الجديد يُقرَّب حسب إعداد التقريب.'),
      h('div', { class: 'rep-filters' }, supplier, category, tax, pct, h('button', { class: 'btn', type: 'button', onclick: preview }, 'عرض المعاينة')),
      out,
      h('div', { class: 'actions' }, applyBtn, h('button', { class: 'btn', type: 'button', onclick: () => dialog.close() }, 'إغلاق')));
    dialog.addEventListener('close', () => { dialog.remove(); resolve(done); });
    document.body.append(dialog);
    dialog.showModal();
  });
}

const toFilsLocal = (text) => Math.round(Number(String(text).replace(',', '.')) * 1000) || 0;

// تعديل التجزئة بالجملة: أسعار الشريط والحبة لمواد كثيرة في جدول واحد.
export function openBulkRetail() {
  return new Promise((resolve) => {
    let done = false;
    let rows = [];
    const search = h('input', { type: 'search', placeholder: 'ابحث باسم المادة', style: 'flex:1;min-width:200px' });
    const supplier = h('select', {}, h('option', { value: 0 }, 'كل الموردين'), ...lookups.suppliers.map((s) => h('option', { value: s.id }, s.name)));
    const missing = h('input', { type: 'checkbox' });
    const body = h('div', { class: 'ai-body' });
    const info = h('span', { class: 'muted' });
    const load = async () => {
      try {
        rows = (await api.get(`/api/retail-items?q=${encodeURIComponent(search.value.trim())}&supplier_id=${supplier.value}&missing=${missing.checked ? 1 : 0}`)).map((r) => ({ ...r, strip: r.strip_fils ? (r.strip_fils / 1000).toFixed(3) : '', pill: r.pill_fils ? (r.pill_fils / 1000).toFixed(3) : '', dirty: false }));
        draw();
      } catch (err) {
        setChildren(body, h('p', { class: 'ai-error' }, err.message));
      }
    };
    const count = () => { info.textContent = `${rows.length} مادة${rows.length === 300 ? ' (أول 300، ضيّق البحث)' : ''} · معدَّل: ${rows.filter((r) => r.dirty).length}`; };
    // يحسب سعر الشريط والحبة من سعر العلبة بالقسمة، مقرَّباً لأقرب قرش.
    const fill = (r) => {
      const strip = r.strips_per_box > 1 ? Math.round(r.sale_fils / r.strips_per_box / 10) * 10 : 0;
      const perBox = r.strips_per_box * r.pills_per_strip;
      const pill = r.pills_per_strip > 1 ? Math.round(r.sale_fils / perBox / 10) * 10 : 0;
      r.strip = strip ? (strip / 1000).toFixed(3) : '';
      r.pill = pill ? (pill / 1000).toFixed(3) : '';
      r.dirty = true;
    };
    const draw = () => {
      setChildren(body, rows.length ? h('table', { class: 'grid' },
        h('thead', {}, h('tr', {}, h('th', {}, 'المادة'), h('th', { class: 'num' }, 'سعر العلبة'), h('th', { class: 'num' }, 'أشرطة × حبات'), h('th', {}, 'سعر الشريط'), h('th', {}, 'سعر الحبة'))),
        h('tbody', {}, ...rows.map((r) => h('tr', {},
          h('td', { class: 'ltr' }, r.name), h('td', { class: 'num' }, money(r.sale_fils)), h('td', { class: 'num' }, `${r.strips_per_box} × ${r.pills_per_strip}`),
          h('td', {}, h('input', { type: 'text', inputMode: 'decimal', class: 'num ltr w-qty', value: r.strip, disabled: r.strips_per_box <= 1, 'aria-label': 'سعر الشريط', oninput: (e) => { r.strip = e.target.value; r.dirty = true; count(); } })),
          h('td', {}, h('input', { type: 'text', inputMode: 'decimal', class: 'num ltr w-qty', value: r.pill, disabled: r.pills_per_strip <= 1, 'aria-label': 'سعر الحبة', oninput: (e) => { r.pill = e.target.value; r.dirty = true; count(); } })))))) : h('p', { class: 'muted' }, 'لا مواد تجزئة مطابقة.'));
      count();
    };
    let timer;
    search.oninput = () => { clearTimeout(timer); timer = setTimeout(load, 300); };
    supplier.onchange = load;
    missing.onchange = load;
    const dialog = h('dialog', { class: 'ask ai-dialog', style: 'width:min(900px,96vw)' },
      h('h3', {}, 'تعديل التجزئة بالجملة'),
      h('div', { class: 'rep-filters' }, search, supplier, h('label', { class: 'check' }, missing, ' بلا سعر تجزئة فقط')),
      body,
      h('div', { class: 'actions' },
        h('button', { class: 'btn primary', type: 'button', onclick: async () => {
          const changed = rows.filter((r) => r.dirty);
          if (!changed.length) return toast('لم تعدّل شيئاً.', 'info');
          try {
            const r = await api.post('/api/retail-items', { rows: changed.map((x) => ({ id: x.id, strip_fils: toFilsLocal(x.strip), pill_fils: toFilsLocal(x.pill) })) });
            done = true;
            toast(`حُفظت أسعار التجزئة لـ ${r.count} مادة.`);
            load();
          } catch (err) {
            toast(err.message, 'error');
          }
        } }, 'حفظ التعديلات'),
        h('button', { class: 'btn', type: 'button', title: 'يقسم سعر العلبة على عدد الأشرطة والحبات لكل المواد المعروضة', onclick: () => { rows.forEach(fill); draw(); toast('حُسبت الأسعار من سعر العلبة. راجعها ثم احفظ.', 'info'); } }, 'احسب الكل من سعر العلبة'),
        info, h('button', { class: 'btn', type: 'button', onclick: () => dialog.close() }, 'إغلاق')));
    dialog.addEventListener('close', () => { dialog.remove(); resolve(done); });
    document.body.append(dialog);
    dialog.showModal();
    load();
  });
}

// بطاقة دمج الموردين المكررين في التعريفات.
export function supplierMergeCard(onChanged) {
  const box = h('div', {});
  const card = h('section', { class: 'card', style: 'grid-column: 1 / -1' }, h('h3', {}, 'دمج الموردين المكررين'), box);
  if (window.__DEMO__) { setChildren(box, h('p', { class: 'muted' }, 'يعمل في البرنامج الفعلي على Replit.')); return card; }
  const merge = async (from, into) => {
    if (!(await confirmDialog({ title: 'تأكيد الدمج', confirmLabel: 'دمج الموردَين', danger: true, message: `ستنتقل مواد وفواتير وسندات ورصيد «${from.name}» إلى «${into.name}» ثم يُحذف الأول. لا يمكن التراجع.` }))) return;
    try {
      await api.post(`/api/suppliers/${from.id}/merge`, { into_id: into.id });
      toast(`دُمج «${from.name}» في «${into.name}».`);
      await onChanged();
    } catch (err) {
      toast(err.message, 'error');
    }
  };
  const draw = async () => {
    let groups = [];
    try { groups = await api.get('/api/suppliers/duplicates'); } catch (err) { return setChildren(box, h('p', { class: 'muted' }, err.message)); }
    const from = h('select', {}, h('option', { value: 0 }, 'المورد المكرر (يُحذف)'), ...lookups.suppliers.map((s) => h('option', { value: s.id }, s.name)));
    const into = h('select', {}, h('option', { value: 0 }, 'المورد الصحيح (يبقى)'), ...lookups.suppliers.map((s) => h('option', { value: s.id }, s.name)));
    const pick = (id) => lookups.suppliers.find((s) => s.id === Number(id));
    setChildren(box,
      groups.length ? h('div', {}, h('p', { class: 'muted' }, `وُجدت ${groups.length} مجموعة بأسماء متشابهة. اضغط «ادمج في هذا» عند الاسم الذي تريد إبقاءه.`),
        ...groups.slice(0, 30).map((g) => h('div', { class: 'ai-suggest' }, ...g.map((s) => h('div', { style: 'display:flex;gap:10px;align-items:center;padding:3px 0' },
          h('b', {}, s.name), h('span', { class: 'muted' }, `${s.items} مادة · ${s.docs} مستند`),
          h('button', { class: 'btn small', type: 'button', onclick: async () => { for (const other of g.filter((x) => x.id !== s.id)) await merge(other, s); } }, 'ادمج في هذا'))))))
        : h('p', { class: 'muted' }, 'لا أسماء موردين متشابهة.'),
      h('div', { class: 'rep-filters', style: 'margin-top:12px' }, from, h('span', {}, '←'), into,
        h('button', { class: 'btn', type: 'button', onclick: () => { const a = pick(from.value); const b = pick(into.value); if (!a || !b) return toast('اختر الموردَين.', 'warning'); merge(a, b); } }, 'دمج يدوي')));
  };
  draw();
  return card;
}

// قراءة أرصدة الموردين والعملاء من نسخة Smart وحفظها أرصدة افتتاحية.
export function importSmartBalances() {
  return new Promise((resolve) => {
    let done = false;
    const out = h('div', { class: 'ai-body' });
    const file = h('input', { type: 'file', accept: '.dmp', hidden: true });
    const send = async (f, params) => {
      const res = await fetch(`/api/import/smart-balances${params}`, { method: 'POST', headers: { 'Content-Type': 'application/octet-stream' }, body: f });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || 'تعذرت القراءة');
      return data;
    };
    const table = (rows) => h('table', { class: 'mini' }, h('tbody', {}, ...rows.slice(0, 60).map((r) => h('tr', {}, h('td', {}, r.name), h('td', { class: `num ${r.amount_fils < 0 ? 'neg' : ''}` }, money(r.amount_fils))))));
    file.onchange = async () => {
      const f = file.files[0];
      file.value = '';
      if (!f) return;
      setChildren(out, h('p', { class: 'muted' }, 'جارٍ قراءة الملف…'));
      try {
        const b = await send(f, '');
        setChildren(out,
          h('p', {}, `الأرصدة حتى ${b.as_of}: `, h('b', {}, `${b.suppliers.length} مورداً بمجموع ${money(b.suppliers_total_fils)}`), ' و', h('b', {}, `${b.customers.length} عميلاً بمجموع ${money(b.customers_total_fils)}`), '.'),
          h('div', { class: 'dash-grid' }, h('section', {}, h('h4', {}, 'الموردون (ما علينا)'), table(b.suppliers)), h('section', {}, h('h4', {}, 'العملاء (ما لنا)'), table(b.customers))),
          h('p', { class: 'ai-note' }, 'الرصيد السالب للمورد يعني أنه مدين لنا. الحفظ يستبدل الرصيد الافتتاحي السابق لهذه الحسابات، ولا يمسّ فواتير البرنامج الجديد.'),
          h('button', { class: 'btn primary', type: 'button', onclick: async () => {
            try {
              const r = await send(f, '?apply=1');
              done = true;
              toast(`حُفظت أرصدة ${r.suppliers.length} مورداً و${r.customers.length} عميلاً.`);
              dialog.close();
            } catch (err) {
              toast(err.message, 'error');
            }
          } }, 'حفظها أرصدةً افتتاحية'));
      } catch (err) {
        setChildren(out, h('p', { class: 'ai-error' }, err.message));
      }
    };
    const dialog = h('dialog', { class: 'ask ai-dialog', style: 'width:min(820px,96vw)' }, h('h3', {}, 'قراءة الأرصدة من Smart Pharmacy'),
      h('p', { class: 'muted' }, 'اختر آخر ملف نسخة احتياطية (.dmp). يُحسب رصيد كل مورد وعميل من حركاته في Smart: الفواتير الآجلة ناقص المرتجعات وسندات الصرف والقبض.'),
      h('button', { class: 'btn', type: 'button', onclick: () => file.click() }, 'اختيار ملف النسخة الاحتياطية'), file, out,
      h('div', { class: 'actions' }, h('button', { class: 'btn', type: 'button', onclick: () => dialog.close() }, 'إغلاق')));
    dialog.addEventListener('close', () => { dialog.remove(); resolve(done); });
    document.body.append(dialog);
    dialog.showModal();
  });
}
