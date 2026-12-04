import { api, lookups, refreshLookups } from '../api.js';
import { usersCard, can, session } from '../auth-ui.js';
import { jofotaraCard } from '../jofotara-ui.js';
import { supplierMergeCard } from '../stock-tools.js';
import { openParties } from '../insights-ui.js';
import { h, toast, confirmDialog, promptDialog, setChildren } from '../ui.js';

const METHODS = [
  ['multiply', 'ضرب: التكلفة × (1 + الضريبة) × (1 + الربح)'],
  ['add', 'جمع: التكلفة × (1 + الضريبة + الربح)'],
  ['none', 'بدون اقتراح، السعر يدوي'],
];

export async function definitionsPage(view, { onLookupsChanged }) {
  const grid = h('div', { class: 'defs' });
  view.append(h('div', { class: 'page-head' }, h('h1', {}, 'التعريفات')), grid);

  async function changed() {
    await refreshLookups();
    onLookupsChanged?.();
    render();
  }

  // قائمة بسيطة: إضافة، إعادة تسمية، حذف.
  function simpleList({ title, path, rows, label, ltr = false }) {
    const input = h('input', { type: 'text', class: ltr ? 'ltr' : '', placeholder: `${label} جديد`, autocomplete: 'off' });
    const add = async (e) => {
      e.preventDefault();
      if (!input.value.trim()) return input.focus();
      try {
        await api.post(path, { name: input.value });
        await changed();
      } catch (err) {
        toast(err.message, 'error');
      }
    };
    return h('section', { class: 'card' },
      h('h3', {}, `${title} (${rows.length})`),
      h('form', { class: 'add-row', onsubmit: add }, input, h('button', { class: 'btn primary', type: 'submit' }, 'إضافة')),
      rows.length
        ? h('ul', { class: 'def-list' }, ...rows.map((row) =>
            h('li', {},
              h('span', { class: ltr ? 'ltr' : '' }, row.name),
              row.is_active === 0 ? h('span', { class: 'tag off' }, 'موقوف') : null,
              h('div', { class: 'spacer' }),
              h('button', {
                class: 'btn small', onclick: async () => {
                  const saved = await promptDialog({
                    title: `تعديل ${label}`, label, value: row.name,
                    save: (name) => api.put(`${path}/${row.id}`, { ...row, name }),
                  });
                  if (saved) await changed();
                },
              }, 'تعديل'),
              h('button', {
                class: 'btn small danger', onclick: async () => {
                  const ok = await confirmDialog({ title: `حذف ${label}`, message: `سيُحذف «${row.name}». لا يُحذف ما هو مستخدم في مواد.`, confirmLabel: 'حذف', danger: true });
                  if (!ok) return;
                  try {
                    await api.del(`${path}/${row.id}`);
                    await changed();
                  } catch (err) {
                    toast(err.message, 'error');
                  }
                },
              }, 'حذف'))))
        : h('p', { class: 'muted', style: 'margin:10px 0 0' }, `لا يوجد ${label} معرّف بعد.`));
  }

  function pricingRules() {
    return h('section', { class: 'card', style: 'grid-column: 1 / -1' },
      h('h3', {}, 'قواعد اقتراح سعر البيع'),
      h('p', { class: 'muted', style: 'margin:0 0 10px' }, 'تقترح القاعدة سعر البيع من التكلفة عند تعريف المادة وإدخال فاتورة الشراء، ويبقى السعر قابلاً للتعديل.'),
      h('table', { class: 'mini' },
        h('thead', {}, h('tr', {}, h('th', {}, 'فئة الضريبة'), h('th', {}, 'طريقة الاقتراح'), h('th', {}, 'نسبة الربح %'), h('th', {}))),
        h('tbody', {}, ...lookups.taxes.map((t) => {
          const method = h('select', {}, ...METHODS.map(([value, text]) => h('option', { value, selected: t.price_method === value }, text)));
          const margin = h('input', { type: 'number', class: 'num ltr', value: t.margin_pct, min: '0', step: 'any', style: 'max-width:110px' });
          return h('tr', {},
            h('td', {}, t.name),
            h('td', {}, method),
            h('td', {}, margin),
            h('td', { class: 'end' }, h('button', {
              class: 'btn small', onclick: async () => {
                try {
                  await api.put(`/api/taxes/${t.id}`, { price_method: method.value, margin_pct: margin.value });
                  await changed();
                  toast(`حُفظت قاعدة ${t.name}`);
                } catch (err) {
                  toast(err.message, 'error');
                }
              },
            }, 'حفظ')));
        }))));
  }

  function general() {
    const name = h('input', { type: 'text', value: lookups.settings.pharmacy_name || '' });
    const round = h('select', {}, ...[[1, 'بدون تقريب'], [5, 'أقرب 5 فلوس'], [10, 'أقرب قرش (10 فلوس)'], [50, 'أقرب 5 قروش']].map(([value, text]) =>
      h('option', { value, selected: lookups.settings.price_round_fils === value }, text)));
    const phone = h('input', { type: 'text', class: 'ltr', value: lookups.settings.pharmacy_phone || '' });
    const address = h('input', { type: 'text', value: lookups.settings.pharmacy_address || '' });
    // الشعار: يُصغَّر في المتصفح قبل الحفظ ليبقى خفيفاً على المطبوعات.
    let logo = lookups.settings.pharmacy_logo || '';
    const preview = h('div', { class: 'logo-preview' });
    const removeBtn = h('button', { class: 'btn small', type: 'button', onclick: () => { logo = ''; drawLogo(); toast('أُزيل الشعار. اضغط «حفظ» للتثبيت.', 'info'); } }, 'إزالة الشعار');
    const drawLogo = () => {
      setChildren(preview, logo ? h('img', { src: logo, alt: 'شعار الصيدلية' }) : h('span', { class: 'muted' }, 'لا شعار'));
      removeBtn.hidden = !logo;
    };
    const file = h('input', { type: 'file', accept: 'image/png,image/jpeg,image/webp', hidden: true, onchange: () => {
      const f = file.files[0];
      if (!f) return;
      const img = new Image();
      const url = URL.createObjectURL(f);
      img.onload = () => {
        const scale = Math.min(1, 480 / Math.max(img.width, img.height));
        const canvas = document.createElement('canvas');
        canvas.width = Math.round(img.width * scale);
        canvas.height = Math.round(img.height * scale);
        canvas.getContext('2d').drawImage(img, 0, 0, canvas.width, canvas.height);
        logo = canvas.toDataURL('image/png');
        URL.revokeObjectURL(url);
        drawLogo();
        toast('اختير الشعار. اضغط «حفظ» ليظهر في البرنامج وعلى المطبوعات.', 'info');
      };
      img.onerror = () => toast('تعذر قراءة الصورة. اختر صورة PNG أو JPG.', 'error');
      img.src = url;
      file.value = '';
    } });
    drawLogo();
    return h('section', { class: 'card', style: 'grid-column: 1 / -1' },
      h('h3', {}, 'إعدادات عامة'),
      h('div', { class: 'fields' },
        h('div', { class: 'field w3' }, h('label', {}, 'شعار الصيدلية'),
          h('div', { class: 'logo-field' }, preview,
            h('div', { class: 'logo-actions' },
              h('button', { class: 'btn small', type: 'button', onclick: () => file.click() }, 'اختيار صورة'), removeBtn, file)),
          h('div', { class: 'hint' }, 'يظهر في القائمة وعلى الفواتير والإيصالات المطبوعة.')),
        h('div', { class: 'field w6' }, h('label', {}, 'اسم الصيدلية'), name),
        h('div', { class: 'field w3' }, h('label', {}, 'الهاتف'), phone),
        h('div', { class: 'field w6' }, h('label', {}, 'العنوان'), address),
        h('div', { class: 'field' }, h('label', {}, 'تقريب السعر المقترح'), round),
        h('div', { class: 'field w2', style: 'justify-content:flex-end' }, h('button', {
          class: 'btn primary', onclick: async () => {
            try {
              await api.put('/api/settings', { pharmacy_name: name.value, price_round_fils: Number(round.value), pharmacy_logo: logo, pharmacy_phone: phone.value, pharmacy_address: address.value });
              await changed();
              toast('حُفظت الإعدادات');
            } catch (err) {
              toast(err.message, 'error');
            }
          },
        }, 'حفظ'))));
  }

  // نقل البيانات من Smart Pharmacy: معاينة ثم استيراد.
  function importCard() {
    const out = h('div', {});
    const file = h('input', { type: 'file', accept: '.dmp', hidden: true });
    const send = async (f, params) => {
      const res = await fetch(`/api/import/smart-dump${params}`, { method: 'POST', headers: { 'Content-Type': 'application/octet-stream' }, body: f });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || 'تعذر الاستيراد');
      return data;
    };
    const jod = (fils) => (fils / 1000).toLocaleString('en', { minimumFractionDigits: 3 });
    file.onchange = async () => {
      const f = file.files[0];
      file.value = '';
      if (!f) return;
      setChildren(out, h('p', { class: 'muted' }, 'جارٍ قراءة الملف… قد يأخذ دقيقة.'));
      try {
        const { summary: s, current } = await send(f, '');
        const docs = Object.values(s.documents).reduce((n, d) => n + d.count, 0);
        const hasData = current.items || current.documents;
        const replace = h('input', { type: 'checkbox' });
        const go = h('button', { class: 'btn primary', type: 'button', onclick: async () => {
          if (hasData && !replace.checked) return toast('فعّل «استبدال البيانات الحالية» أولاً.', 'warning');
          go.disabled = true;
          setChildren(out, h('p', { class: 'muted' }, 'جارٍ الاستيراد… لا تغلق الصفحة.'));
          try {
            await send(f, `?apply=1${hasData ? '&replace=1' : ''}`);
            await changed();
            toast(`تم نقل ${s.items.toLocaleString('en')} مادة و${docs.toLocaleString('en')} مستنداً من Smart Pharmacy${hasData ? ' بدل البيانات السابقة، بلا تكرار' : ''}.`);
          } catch (err) {
            setChildren(out, h('p', { class: 'ai-error' }, err.message));
          }
        } }, 'تنفيذ الاستيراد');
        setChildren(out,
          h('ul', { class: 'help-list' },
            h('li', {}, `المواد: ${s.items.toLocaleString('en')}، منها لها رصيد ${s.stock_items.toLocaleString('en')} في ${s.lots.toLocaleString('en')} تشغيلة بقيمة ${jod(s.stock_value_fils)} دينار.`),
            h('li', {}, `الموردون: ${s.suppliers}، الأسماء العلمية: ${s.scientific_names}، باركودات إضافية: ${s.barcodes.toLocaleString('en')}.`),
            h('li', {}, `أرشيف المستندات: ${docs.toLocaleString('en')} مستنداً للعرض، والترقيم الجديد يكمل من حيث توقف البرنامج القديم.`)),
          hasData ? h('label', { class: 'check' }, replace, ` تحديث: استبدال البيانات الحالية بهذه النسخة (${current.items} مادة و${current.documents} مستنداً تُستبدل ولا تتكرر)`) : null,
          hasData ? h('p', { class: 'muted' }, 'يُستبدل: المواد والأرصدة والموردون وكل الفواتير والسندات وتعريف الحسابات. يبقى: المستخدمون، الإعدادات والشعار، مفاتيح الفوترة، سندات القبض والصرف وإغلاقات الورديات، المرضى والتأمين. تنبيه: أي فاتورة أُدخلت في هذا البرنامج وليست في Smart تُحذف.') : null,
          h('div', { style: 'margin-top:10px' }, go));
      } catch (err) {
        setChildren(out, h('p', { class: 'ai-error' }, err.message));
      }
    };
    return h('section', { class: 'card', style: 'grid-column: 1 / -1' },
      h('h3', {}, 'نقل البيانات من Smart Pharmacy'),
      h('p', { class: 'muted' }, 'اختر آخر ملف نسخة احتياطية (.dmp) من مجلد Backup. تظهر معاينة أولاً ولا يتغير شيء حتى تضغط «تنفيذ الاستيراد». كلمات المرور لا تُنقل.'),
      window.__DEMO__ ? h('p', { class: 'muted' }, 'النقل يعمل في البرنامج الفعلي على Replit، وليس في النسخة التجريبية.') : h('button', { class: 'btn', type: 'button', onclick: () => file.click() }, 'اختيار ملف النسخة الاحتياطية'),
      file, out);
  }

  function render() {
    setChildren(grid, 
      can('definitions') ? general() : null,
      can('users') ? usersCard() : null,
      can('definitions') ? jofotaraCard() : null,
      window.__DEMO__ ? null : h('section', { class: 'card', style: 'grid-column: 1 / -1' }, h('h3', {}, 'تعريف الحسابات'),
        h('p', { class: 'muted' }, 'العملاء والحسابات كما في Smart: الاسم العربي والأجنبي، النوع، الرمز، رقم البطاقة، الرصيد الافتتاحي، القائمة السوداء، الزبون المميز، وكلمة سر الحساب.'),
        h('button', { class: 'btn primary', type: 'button', onclick: openParties }, 'فتح تعريف الحسابات')),
      can('definitions') ? importCard() : null,
      can('definitions') ? supplierMergeCard(changed) : null,
      can('definitions') && !window.__DEMO__ ? h('section', { class: 'card', style: 'grid-column: 1 / -1' }, h('h3', {}, 'النسخ الاحتياطي'),
        session.database_storage === 'postgres'
          ? h('p', { class: 'muted' }, 'البيانات محفوظة في PostgreSQL الدائمة وليست في ملفات النشر. لإدارة الاسترجاع والنسخ اليومية افتح Database ← Production ← Settings في Replit. تحقق من إعدادات الاسترجاع قبل الاعتماد عليها.')
          : h('p', { class: 'muted' }, 'نزّل نسخة كاملة من قاعدة البيانات واحفظها خارج Replit (حاسوبك أو قرص خارجي). يُنصح بها يومياً. الملف يحتوي كل البيانات ومفاتيح الربط، فلا تشاركه.'),
        session.database_storage === 'postgres'
          ? h('a', { class: 'btn', href: 'https://docs.replit.com/cloud-services/storage-and-databases/production-databases', target: '_blank', rel: 'noopener noreferrer' }, 'إرشادات إدارة قاعدة الإنتاج')
          : h('a', { class: 'btn', href: '/api/backup', download: '' }, 'تنزيل نسخة احتياطية الآن')) : null,
      pricingRules(),
      simpleList({ title: 'الموردون والوكلاء', path: '/api/suppliers', rows: lookups.suppliers, label: 'مورد' }),
      simpleList({ title: 'الأسماء العلمية', path: '/api/scientific-names', rows: lookups.scientific_names, label: 'اسم علمي', ltr: true }),
      simpleList({ title: 'التصنيفات', path: '/api/categories', rows: lookups.categories, label: 'تصنيف' }),
      simpleList({ title: 'مواقع الرفوف', path: '/api/shelves', rows: lookups.shelves, label: 'رف' }));
  }

  render();
}
