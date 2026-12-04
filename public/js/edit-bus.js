// طلب تعديل مستند محفوظ: ينتقل إلى شاشته (البيع أو المشتريات) ويسلّمها المستند لتحميله في المحرر.
let pending = null;

export function requestEdit(doc) {
  pending = doc;
  const route = doc.type === 'sale' ? 'sales' : 'purchases';
  if (location.hash.replace(/^#\/?/, '') !== route) location.hash = route;
  window.dispatchEvent(new CustomEvent('edit-document'));
}

// تستلم الشاشة المستند المعلّق إن كان من أنواعها.
export function takeEdit(types) {
  if (!pending || !types.includes(pending.type)) return null;
  const doc = pending;
  pending = null;
  return doc;
}
