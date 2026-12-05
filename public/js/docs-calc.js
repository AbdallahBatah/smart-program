// حسابات فواتير الشراء والبيع، مشتركة بين الخادم والواجهة. كل المبالغ بالفلس.
import { applyDiscount } from './pricing.js';

const sum = (arr, fn) => arr.reduce((s, x) => s + fn(x), 0);

// يوزّع مبلغاً على السطور بنسبة قيمها، ويضع فرق التقريب على أكبر سطر ليبقى المجموع مطابقاً.
export function distribute(amount, weights) {
  const total = sum(weights, (w) => w);
  if (!amount || !total) return weights.map(() => 0);
  const shares = weights.map((w) => Math.round((amount * w) / total));
  const diff = amount - sum(shares, (s) => s);
  if (diff) shares[weights.indexOf(Math.max(...weights))] += diff;
  return shares;
}

// فاتورة الشراء.
// السطر: { qty, bonus, cost_fils, discount_pct, discount_kind, tax_pct } والكميات بالعلب.
// خصم الفاتورة: { type: 'pct' | 'amount', value, kind } حيث kind = 'bonus' (قسمة) أو 'plain' (طرح).
export function calcPurchase({ lines, discount = null }) {
  const base = lines.map((l) => {
    const gross = Math.round((Number(l.qty) || 0) * (l.cost_fils || 0));
    return { gross, net: applyDiscount(gross, Number(l.discount_pct) || 0, l.discount_kind || 'bonus') };
  });
  const subtotal = sum(base, (b) => b.net);
  let invoiceDiscount = 0;
  if (discount && Number(discount.value) > 0) {
    invoiceDiscount = discount.type === 'amount'
      ? Math.round(discount.value)
      : subtotal - applyDiscount(subtotal, Number(discount.value), discount.kind || 'bonus');
    invoiceDiscount = Math.max(0, Math.min(invoiceDiscount, subtotal));
  }
  const shares = distribute(invoiceDiscount, base.map((b) => b.net));
  const out = lines.map((l, i) => {
    const net = base[i].net - shares[i];
    const tax = Math.round((net * (Number(l.tax_pct) || 0)) / 100);
    const boxes = (Number(l.qty) || 0) + (Number(l.bonus) || 0);
    return {
      gross_fils: base[i].gross,
      net_fils: net,
      tax_fils: tax,
      total_fils: net + tax,
      // كلفة العلبة الفعلية بعد كل الخصومات، مع توزيع البونص على الكمية.
      unit_cost_fils: boxes > 0 ? Math.round(net / boxes) : 0,
    };
  });
  const gross = sum(base, (b) => b.gross);
  const net = subtotal - invoiceDiscount;
  const tax = sum(out, (o) => o.tax_fils);
  return {
    lines: out,
    gross_fils: gross,
    line_discount_fils: gross - subtotal,
    invoice_discount_fils: invoiceDiscount,
    net_fils: net,
    tax_fils: tax,
    total_fils: net + tax,
  };
}

// الكمية بطريقة البرنامج القديم: الجزء الصحيح علب، والكسر بالألف وحدات تجزئة (2.003 = علبتان و3 وحدات).
export function parseSaleQty(text) {
  const n = Number(String(text).replace(',', '.'));
  if (!Number.isFinite(n) || n <= 0) return null;
  const boxes = Math.floor(n + 1e-9);
  const units = Math.round((n - boxes) * 1000);
  return { boxes, units };
}

export function formatSaleQty({ boxes, units }) {
  return units ? (boxes + units / 1000).toFixed(3) : String(boxes);
}

// فاتورة البيع. الأسعار شاملة الضريبة.
// السطر: { boxes, units, box_fils, unit_fils, discount_pct, tax_pct }
// خصم الفاتورة: { type: 'pct' | 'amount' | 'final', value } و final = المبلغ الذي سيدفعه الزبون. القيمة السالبة زيادة.
export function calcSale({ lines, discount = null }) {
  const base = lines.map((l) => {
    const gross = (l.boxes || 0) * (l.box_fils || 0) + (l.units || 0) * (l.unit_fils || 0);
    const net = Math.round(gross * (1 - (Number(l.discount_pct) || 0) / 100));
    return { gross, net };
  });
  const subtotal = sum(base, (b) => b.net);
  let invoiceDiscount = 0;
  if (discount && discount.value !== null && discount.value !== undefined && discount.value !== '') {
    const v = Number(discount.value);
    if (discount.type === 'pct') invoiceDiscount = Math.round((subtotal * v) / 100);
    else if (discount.type === 'amount') invoiceDiscount = Math.round(v);
    else if (discount.type === 'final') invoiceDiscount = subtotal - Math.round(v);
    // خصم سالب = زيادة على الفاتورة (أخذ البائع أكثر من السعر). الحدّان: لا يتجاوز المجموع نزولاً ولا يضاعفه صعوداً.
    invoiceDiscount = Math.max(-subtotal, Math.min(invoiceDiscount, subtotal));
  }
  const shares = distribute(invoiceDiscount, base.map((b) => b.net));
  const out = lines.map((l, i) => {
    const total = base[i].net - shares[i];
    const rate = (Number(l.tax_pct) || 0) / 100;
    return { gross_fils: base[i].gross, net_fils: base[i].net, total_fils: total, tax_fils: Math.round(total - total / (1 + rate)) };
  });
  const gross = sum(base, (b) => b.gross);
  return {
    lines: out,
    gross_fils: gross,
    line_discount_fils: gross - subtotal,
    invoice_discount_fils: invoiceDiscount,
    invoice_discount_pct: subtotal ? (invoiceDiscount / subtotal) * 100 : 0,
    total_fils: subtotal - invoiceDiscount,
    tax_fils: sum(out, (o) => o.tax_fils),
  };
}
