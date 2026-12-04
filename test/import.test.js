import test from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../server/db.js';
import { mapSmartPharmacyRows, mapSalesLines, parseExpiry, splitQuantity, summarize } from '../server/import/smart-pharmacy.js';
import { importItems, enrichFromSales } from '../server/import/apply.js';

const HEADER = ['الرمز', 'اسم المادة', 'الحد الادنى', 'سعر الشراء', 'الكلفة', 'سعر البيع', 'الضريبة', 'المتوفر', 'المجموع', 'المورد', 'المجموعة', 'الموقع', 'تاريخ الانتهاء'];
const SHEET = [
  [], ['كشف المواد'], [], HEADER,
  ['6251599008043', 'KLICK 100MG 25TAB', '0', 19.08, 9.54, 25, 4, 0.003, 1.1448, null, null, null, '30/03/2028'],
  ['6251148140415', 'MOTILAT (10 MG) (30 TAB)', '2', 1.635, 1.71156, 2.54, 4, 2.001, 3.48017, 'شركة الرام', null, 'F / 11', '30/02/2031'],
  ['603', 'NIPPLES ALL SIZE', '0', 0.095, 0.08432, 0.75, 16, 294, 24.79008, null, null, null, null],
  ['829', 'علب تراكيب 100 مل', '0', 0.1, 0.1, 0.25, 10, 5, 0.5, null, null, null, null],
  ['603', 'DUPLICATE CODE', '0', 1, 1, 2, 16, 1, 1, null, null, null, null],
];

test('تاريخ الانتهاء: تحويل الصيغة وضبط اليوم غير الصحيح', () => {
  assert.equal(parseExpiry('30/03/2028'), '2028-03-30');
  assert.equal(parseExpiry('30/02/2031'), '2031-02-28');
  assert.equal(parseExpiry(null), null);
});

test('الرصيد بالكسور: استخراج عدد الوحدات في العلبة من المجموع', () => {
  assert.deepEqual(splitQuantity(0.003, 9.54, 1.1448), { whole: 0, units: 3, perBox: 25, derived: true });
  assert.deepEqual(splitQuantity(294, 0.08432, 24.79), { whole: 294, units: 0, perBox: 1, derived: true });
  assert.equal(splitQuantity(0.003, 0, 0).derived, false); // بلا كلفة: يبقى الكسر كما هو
});

test('تحويل كشف المواد وتخطي الرمز المكرر', () => {
  const mapped = mapSmartPharmacyRows(SHEET);
  assert.equal(mapped.items.length, 4);
  assert.equal(mapped.issues[0].problem, 'رمز مكرر');
  const motilat = mapped.items[1];
  assert.equal(motilat.per_box, 30);
  assert.equal(motilat.qty_base, 61); // علبتان وحبة
  assert.equal(motilat.shelf, 'F/11');
  assert.equal(summarize(mapped).without_supplier, 3);
});

test('الاستيراد: مواد ورصيد افتتاحي وفئات ضريبة جديدة، وإعادة التشغيل لا تكرر', () => {
  const db = openDb(':memory:');
  const { items } = mapSmartPharmacyRows(SHEET);
  assert.equal(importItems(db, items).inserted, 4);

  const klick = db.prepare("SELECT * FROM items WHERE code = '6251599008043'").get();
  assert.equal(klick.pills_per_strip, 25);
  assert.equal(klick.pill_fils, 1000);
  assert.equal(klick.retail_unit_unknown, 1);
  assert.equal(klick.supplier_id, null);
  assert.equal(db.prepare('SELECT qty_base FROM lots WHERE item_id = ?').get(klick.id).qty_base, 3);
  assert.equal(db.prepare('SELECT price_method FROM tax_rates WHERE rate_pct = 10').get().price_method, 'none');

  const again = importItems(db, items);
  assert.equal(again.inserted, 0);
  assert.equal(again.skipped.length, 4);
});

test('كشف المبيعات: الاسم العلمي وآخر سعر فعلي لوحدة التجزئة', () => {
  const SALES = [
    ['كشف فواتير مبيعات'],
    ['رقم الفاتورة', 'تاريخ الفاتورة', 'اسم المريض', 'رمز المادة', 'اسم المادة', 'الاسم العلمي', 'تاريخ الانتهاء', 'الكمية', 'سعر البيع', 'المجموع'],
    [1, '01/02/2026', null, '6251599008043', 'KLICK 100MG 25TAB', 'SILDENAFIL', '30/03/2028', 0.002, 25, 3],
    [2, '02/02/2026', null, '6251599008043', 'KLICK 100MG 25TAB', 'SILDENAFIL', '30/03/2028', 0.001, 25, 1.75],
    [3, '02/02/2026', null, '6251148140415', 'MOTILAT (10 MG) (30 TAB)', 'DOMPERIDONE', '28/02/2031', 1, 2.54, 2.54],
  ];
  const sales = mapSalesLines(SALES);
  assert.equal(sales.unitPrices.get('6251599008043'), 1750); // آخر بيع بالوحدة
  assert.equal(sales.unitPrices.has('6251148140415'), false); // بيعت علبة كاملة فقط

  const db = openDb(':memory:');
  importItems(db, mapSmartPharmacyRows(SHEET).items);
  assert.deepEqual(enrichFromSales(db, sales), { scientific_names: 2, items_linked: 2, unit_prices: 1 });
  const klick = db.prepare("SELECT i.pill_fils, s.name FROM items i JOIN scientific_names s ON s.id = i.scientific_id WHERE i.code = '6251599008043'").get();
  assert.equal(klick.pill_fils, 1750);
  assert.equal(klick.name, 'SILDENAFIL');
  // إعادة التشغيل لا تغيّر شيئاً.
  assert.deepEqual(enrichFromSales(db, sales), { scientific_names: 0, items_linked: 0, unit_prices: 0 });
});
