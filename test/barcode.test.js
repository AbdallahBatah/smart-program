import test from 'node:test';
import assert from 'node:assert/strict';
import { ean13Valid, ean13Modules, itfModules } from '../public/js/barcode.js';

test('EAN-13: خانة التحقق وطول الرمز وبنيته', () => {
  assert.equal(ean13Valid('4006381333931'), true);
  assert.equal(ean13Valid('4006381333932'), false);
  const m = ean13Modules('4006381333931');
  assert.equal(m.length, 95);
  assert.equal(m.slice(0, 3), '101');
  assert.equal(m.slice(45, 50), '01010');
  assert.equal(m.slice(-3), '101');
  // أول رقم 4 ← الترتيب LGLLGG، والرقم الثاني 0 بترميز L.
  assert.equal(m.slice(3, 10), '0001101');
  // الرقم الأخير 1 بترميز R.
  assert.equal(m.slice(85, 92), '1100110');
});

test('EAN-13: جداول الترميز متسقة (R عكس L، وG مقلوب R)', async () => {
  for (let d = 0; d < 10; d++) {
    const code = `0${String(d).repeat(6)}${String(d).repeat(6)}`; // أول رقم 0 ← كله L ثم R
    const m = ean13Modules(code);
    const l = m.slice(3, 10);
    const r = m.slice(50, 57);
    assert.equal(r, [...l].map((b) => (b === '1' ? '0' : '1')).join(''), `digit ${d}`);
    const g = ean13Modules(`1${String(d).repeat(12)}`).slice(17, 24); // الخانة الثالثة مع الرقم الأول 1 ← G
    assert.equal(g, [...r].reverse().join(''), `digit ${d}`);
    // كل رقم: 7 وحدات، يبدأ L بفراغ وينتهي بخط.
    assert.equal(l[0], '0');
    assert.equal(l[6], '1');
  }
});

test('ITF: طول الرمز وعدد العريض في كل رقم', () => {
  // زوج واحد: 5 خطوط + 5 فراغات، في كل منها عريضان ← (3 رفيع + 2 عريض×3) × 2 = 18 وحدة.
  assert.equal(itfModules('12').length, 4 + 18 + 5);
  assert.equal(itfModules('123').length, 4 + 36 + 5); // يُضاف صفر في البداية
  // 0 = nnwwn للخطوط والفراغات معاً: خ ف خ ف خخخ ففف خخخ ففف خ ف
  assert.equal(itfModules('00'), '1010' + '10' + '10' + '111000' + '111000' + '10' + '11101');
});
