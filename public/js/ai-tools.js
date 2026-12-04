// نوافذ المساعد الذكي المستخدمة من شاشات البرنامج: تعارض الأدوية، معلومات المادة، قراءة فاتورة المورد.
// كل ما يعرضه الذكاء الاصطناعي معلومات مساندة، والقرار للصيدلاني.
import { api } from './api.js';
import { h, setChildren, toast } from './ui.js';

export const AI_NOTE = 'معلومات مساندة من الذكاء الاصطناعي. راجعها بحكمك المهني قبل الاعتماد عليها.';
const SEVERITY = { high: ['bad', 'خطير'], medium: ['warn', 'متوسط'], low: ['info', 'بسيط'] };

// نافذة بعنوان ومحتوى يُملأ بعد وصول الرد.
function panel(title, width = 620) {
  const body = h('div', { class: 'ai-body' }, h('p', { class: 'ai-wait' }, 'المساعد يحضّر الجواب…'));
  const dialog = h('dialog', { class: 'ask ai-dialog', style: `width:min(${width}px,95vw)` },
    h('h3', {}, title), body,
    h('p', { class: 'ai-note' }, AI_NOTE),
    h('div', { class: 'actions' }, h('button', { class: 'btn', type: 'button', onclick: () => dialog.close() }, 'إغلاق')));
  dialog.addEventListener('close', () => dialog.remove());
  document.body.append(dialog);
  dialog.showModal();
  return { dialog, body, fail: (err) => setChildren(body, h('p', { class: 'ai-error' }, err.message)) };
}

const list = (title, rows, cls = '') => (rows?.length ? h('section', { class: `ai-sec ${cls}` }, h('h4', {}, title), h('ul', {}, ...rows.map((r) => h('li', {}, r)))) : null);
const para = (title, text) => (text ? h('section', { class: 'ai-sec' }, h('h4', {}, title), h('p', {}, text)) : null);

// فحص التعارض بين مواد الفاتورة.
export async function checkInteractions(itemIds) {
  const ids = [...new Set(itemIds)];
  if (ids.length < 2) return toast('أضف مادتين على الأقل لفحص التعارض.', 'info');
  const p = panel('فحص تعارض الأدوية');
  try {
    const r = await api.post('/api/ai/interactions', { item_ids: ids });
    setChildren(p.body,
      h('p', { class: r.interactions.length ? 'ai-summary warn' : 'ai-summary ok' }, r.summary || (r.interactions.length ? 'وُجد تعارض.' : 'لم يظهر تعارض مهم بين هذه المواد.')),
      ...r.interactions.map((x) => {
        const [cls, label] = SEVERITY[x.severity] || SEVERITY.low;
        return h('section', { class: `ai-interaction ${cls}` },
          h('div', { class: 'ai-pair' }, h('span', { class: `tag ${cls}` }, label), h('b', { class: 'ltr' }, `${x.a} + ${x.b}`)),
          h('p', {}, x.effect), x.advice ? h('p', { class: 'ai-advice' }, x.advice) : null);
      }),
      list('تكرار علاجي', r.duplicates));
  } catch (err) {
    p.fail(err);
  }
}

// بطاقة معلومات المادة والإرشاد عند الصرف.
export async function showItemInfo(item) {
  const p = panel(`معلومات المادة: ${item.name}`);
  try {
    const { info } = await api.post('/api/ai/item-info', { item_id: item.id });
    setChildren(p.body,
      info.confidence === 'low' ? h('p', { class: 'ai-summary warn' }, 'المساعد غير متأكد من هذا المنتج. راجع النشرة.') : null,
      list('الاستعمالات', info.uses), para('الجرعة', info.dose), list('إرشاد المريض', info.counselling),
      list('تحذيرات', info.warnings, 'warn'), list('آثار جانبية', info.side_effects), para('الحمل والرضاعة', info.pregnancy), para('التخزين', info.storage));
  } catch (err) {
    p.fail(err);
  }
}

// يصغّر الصورة قبل الإرسال حتى لا تكون ثقيلة، مع بقاء النص مقروءاً.
function shrink(file, max = 1800) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    const url = URL.createObjectURL(file);
    img.onload = () => {
      const scale = Math.min(1, max / Math.max(img.width, img.height));
      const canvas = document.createElement('canvas');
      canvas.width = Math.round(img.width * scale);
      canvas.height = Math.round(img.height * scale);
      canvas.getContext('2d').drawImage(img, 0, 0, canvas.width, canvas.height);
      URL.revokeObjectURL(url);
      resolve(canvas.toDataURL('image/jpeg', 0.85).split(',')[1]);
    };
    img.onerror = () => reject(new Error('تعذر قراءة الصورة. اختر صورة JPG أو PNG.'));
    img.src = url;
  });
}

// قراءة فاتورة المورد من صورة. تعيد { supplier, ref_no, date, lines:[{ item_id, qty, bonus, cost, disc, expiry, sale }] }
// بعد أن يراجعها الصيدلاني، أو null إن أُلغيت.
export function readSupplierInvoice() {
  return new Promise((resolve) => {
    let result = null;
    const body = h('div', { class: 'ai-body' });
    const file = h('input', { type: 'file', accept: 'image/*', capture: 'environment', hidden: true });
    const useBtn = h('button', { class: 'btn primary', type: 'button', hidden: true }, 'إدخالها في فاتورة المشتريات');
    const dialog = h('dialog', { class: 'ask ai-dialog', style: 'width:min(880px,96vw)' },
      h('h3', {}, 'قراءة فاتورة المورد من صورة'), body,
      h('p', { class: 'ai-note' }, 'راجع كل سطر قبل الإدخال: الكمية والسعر وتاريخ الانتهاء. الحفظ يبقى بيدك في شاشة المشتريات.'),
      h('div', { class: 'actions' }, useBtn, h('button', { class: 'btn', type: 'button', onclick: () => dialog.close() }, 'إلغاء'), file));
    const start = () => setChildren(body,
      h('p', {}, 'صوّر فاتورة المورد أو اختر صورتها. المساعد يقرأ المورد ورقم الفاتورة والمواد ويطابقها مع المواد المعرَّفة.'),
      h('button', { class: 'btn primary', type: 'button', onclick: () => file.click() }, 'تصوير أو اختيار صورة'));
    file.onchange = async () => {
      const f = file.files[0];
      file.value = '';
      if (!f) return;
      setChildren(body, h('p', { class: 'ai-wait' }, 'المساعد يقرأ الفاتورة… قد يأخذ نصف دقيقة.'));
      try {
        const r = await api.post('/api/ai/read-invoice', { media_type: 'image/jpeg', image_base64: await shrink(f) });
        const rows = r.lines.map((l) => ({ ...l, item_id: l.matches[0]?.id || 0, use: !!l.matches.length }));
        const draw = () => setChildren(body,
          h('div', { class: 'ai-invoice-head' },
            h('span', {}, 'المورد: ', h('b', {}, r.supplier?.name || r.supplier_name || 'غير واضح'), r.supplier ? null : h('span', { class: 'tag warn' }, 'غير معرَّف: اختره في الشاشة')),
            h('span', {}, 'رقم الفاتورة: ', h('b', { class: 'num' }, r.ref_no || '—')),
            h('span', {}, 'التاريخ: ', h('b', { class: 'num' }, r.date || '—'))),
          r.notes ? h('p', { class: 'muted' }, r.notes) : null,
          h('div', { class: 'table-wrap' }, h('table', { class: 'mini' },
            h('thead', {}, h('tr', {}, h('th', {}, ''), h('th', {}, 'كما في الفاتورة'), h('th', {}, 'المادة في البرنامج'), h('th', {}, 'الكمية'), h('th', {}, 'بونص'), h('th', {}, 'السعر'), h('th', {}, 'الانتهاء'))),
            h('tbody', {}, ...rows.map((l) => h('tr', { class: l.matches.length ? '' : 'ai-unmatched' },
              h('td', {}, h('input', { type: 'checkbox', checked: l.use, disabled: !l.matches.length, 'aria-label': 'إدخال السطر', onchange: (e) => { l.use = e.target.checked; } })),
              h('td', { class: 'ltr' }, l.name),
              h('td', {}, l.matches.length
                ? h('select', { class: 'ltr', onchange: (e) => { l.item_id = Number(e.target.value); } }, ...l.matches.map((m) => h('option', { value: m.id }, m.name)))
                : h('span', { class: 'tag warn' }, 'غير معرَّفة: أضفها يدوياً')),
              h('td', { class: 'num' }, l.qty), h('td', { class: 'num' }, l.bonus || ''), h('td', { class: 'num' }, l.cost ? l.cost.toFixed(3) : ''), h('td', { class: 'num' }, l.expiry || '')))))),
          h('p', { class: 'muted' }, `قُرئ ${rows.length} سطراً، وطُوبق ${rows.filter((l) => l.matches.length).length} منها مع مواد البرنامج.`));
        draw();
        useBtn.hidden = !rows.some((l) => l.matches.length);
        useBtn.onclick = () => {
          result = { supplier: r.supplier, ref_no: r.ref_no, date: r.date, lines: rows.filter((l) => l.use && l.item_id) };
          dialog.close();
        };
      } catch (err) {
        setChildren(body, h('p', { class: 'ai-error' }, err.message), h('button', { class: 'btn', type: 'button', onclick: start }, 'محاولة أخرى'));
      }
    };
    dialog.addEventListener('close', () => { dialog.remove(); resolve(result); });
    start();
    document.body.append(dialog);
    dialog.showModal();
  });
}
