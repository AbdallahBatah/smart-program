import test from 'node:test';
import assert from 'node:assert/strict';
import {
  toFils, fromFils, suggestSalePrice, suggestRetailPrices, marginPct, applyDiscount, bonusEffectivePct,
} from '../public/js/pricing.js';

const drug = { rate_pct: 4, margin_pct: 26, price_method: 'multiply' };
const general = { rate_pct: 16, margin_pct: 21, price_method: 'add' };
const exempt = { rate_pct: 0, margin_pct: 0, price_method: 'none' };

test('تحويل الدينار إلى فلس والعكس', () => {
  assert.equal(toFils('5.230'), 5230);
  assert.equal(toFils(0.87), 870);
  assert.equal(toFils(''), null);
  assert.equal(fromFils(4890), '4.890');
});

test('سعر الأدوية: التكلفة × 1.04 × 1.26 (أمثلة من البرنامج الحالي)', () => {
  assert.equal(suggestSalePrice(870, drug), 1140); // IBUGESIC
  assert.equal(suggestSalePrice(3730, drug), 4890); // AMOCLAN
});

test('سعر مواد 16%: التكلفة × 1.37', () => {
  assert.equal(suggestSalePrice(20000, general), 27400);
});

test('المواد المعفاة بلا اقتراح', () => {
  assert.equal(suggestSalePrice(2250, exempt), null);
});

test('أسعار التجزئة من سعر العلبة', () => {
  assert.deepEqual(suggestRetailPrices(6000, 3, 10), { strip_fils: 2000, pill_fils: 200 });
  assert.deepEqual(suggestRetailPrices(6000, 1, 1), { strip_fils: null, pill_fils: null });
});

test('نسبة الربح الفعلية بعد استخراج الضريبة', () => {
  assert.ok(Math.abs(marginPct(870, 1140, 4) - 26) < 0.1);
});

test('خصم البونص قسمة والخصم العادي طرح (أمثلة من فاتورة المشتريات)', () => {
  assert.equal(applyDiscount(4500, 40, 'bonus'), 3214); // SAHHA RICE
  assert.equal(applyDiscount(33050, 15, 'bonus'), 28739); // VOTREX
  assert.equal(applyDiscount(3730, 5, 'bonus'), 3552); // AMOCLAN
  assert.equal(applyDiscount(10000, 20, 'plain'), 8000);
  assert.ok(Math.abs(bonusEffectivePct(20) - 16.667) < 0.001);
});
