// منطق التسعير المشترك بين الخادم والواجهة. كل المبالغ بالفلس.

export const FILS = 1000;

export function toFils(value) {
  if (value === null || value === undefined || value === '') return null;
  const n = Number(value);
  if (!Number.isFinite(n)) return null;
  return Math.round(n * FILS);
}

export function fromFils(fils) {
  if (fils === null || fils === undefined) return '';
  return (fils / FILS).toFixed(3);
}

export function roundTo(fils, step) {
  if (!step || step <= 1) return Math.round(fils);
  return Math.round(fils / step) * step;
}

// سعر البيع المقترح للعلبة (شامل الضريبة) من التكلفة قبل الضريبة.
// يعيد null إذا كانت فئة الضريبة بلا قاعدة اقتراح.
export function suggestSalePrice(costFils, tax, roundStep = 10) {
  if (!tax || tax.price_method === 'none' || !costFils) return null;
  const t = tax.rate_pct / 100;
  const m = tax.margin_pct / 100;
  const factor = tax.price_method === 'add' ? 1 + t + m : (1 + t) * (1 + m);
  return roundTo(costFils * factor, roundStep);
}

// أسعار التجزئة المقترحة من سعر العلبة.
export function suggestRetailPrices(saleFils, stripsPerBox, pillsPerStrip, roundStep = 10) {
  const strips = Math.max(1, stripsPerBox || 1);
  const pills = Math.max(1, pillsPerStrip || 1);
  const strip = strips > 1 ? roundTo(saleFils / strips, roundStep) : null;
  const pill = pills > 1 ? roundTo(saleFils / (strips * pills), roundStep) : null;
  return { strip_fils: strip, pill_fils: pill };
}

// نسبة الربح الفعلية من سعر البيع بعد استخراج الضريبة.
export function marginPct(costFils, saleFils, taxRatePct) {
  if (!costFils || !saleFils) return null;
  const net = saleFils / (1 + taxRatePct / 100);
  return ((net - costFils) / costFils) * 100;
}

// خصم البونص: القسمة على (1 + النسبة). الخصم العادي: الطرح.
export function applyDiscount(amountFils, pct, kind = 'bonus') {
  if (!pct) return amountFils;
  const p = pct / 100;
  return Math.round(kind === 'bonus' ? amountFils / (1 + p) : amountFils * (1 - p));
}

// النسبة الفعلية المعادلة لخصم البونص (20% بونص = 16.67% خصم).
export function bonusEffectivePct(pct) {
  return (pct / (100 + pct)) * 100;
}

// عدد الوحدات الأساسية (حبات) في العلبة.
export function baseUnitsPerBox(item) {
  return Math.max(1, item.strips_per_box || 1) * Math.max(1, item.pills_per_strip || 1);
}
