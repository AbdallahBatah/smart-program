// استيراد «كشف المواد» من Smart Pharmacy كمواد مع رصيد افتتاحي.
//   معاينة بلا تغيير:  npm run import:items -- "كشف المواد.xlsx"
//   تنفيذ الاستيراد:    npm run import:items -- "كشف المواد.xlsx" --apply
//   مع كشف المبيعات:    npm run import:items -- "كشف المواد.xlsx" --sales "كشف فواتير مبيعات.xlsx" --apply
// كشف المبيعات التفصيلي يضيف الأسماء العلمية وآخر سعر فعلي لوحدة التجزئة.
import { readFileSync } from 'node:fs';
import { openDb } from '../server/db.js';
import { readXlsxRows } from '../server/import/xlsx.js';
import { mapSmartPharmacyRows, mapSalesLines, summarize } from '../server/import/smart-pharmacy.js';
import { importItems, enrichFromSales } from '../server/import/apply.js';

const args = process.argv.slice(2);
const salesAt = args.indexOf('--sales');
const salesFile = salesAt >= 0 ? args[salesAt + 1] : null;
const file = args.find((a, i) => !a.startsWith('--') && i !== salesAt + 1);
const apply = args.includes('--apply');
if (!file) {
  console.error('حدد مسار ملف Excel. مثال: npm run import:items -- "كشف المواد.xlsx"');
  process.exit(1);
}

const mapped = mapSmartPharmacyRows(readXlsxRows(readFileSync(file)));
const s = summarize(mapped);
const jod = (fils) => (fils / 1000).toFixed(3);

console.log(`المواد في الملف: ${s.items}`);
console.log(`قيمة المخزون بالكلفة: ${jod(s.stock_value_fils)} دينار`);
console.log(`فئات الضريبة: ${Object.entries(s.taxes).map(([pct, n]) => `${pct}% (${n})`).join('، ')}`);
console.log(`الموردون: ${s.suppliers}، مواد بلا مورد: ${s.without_supplier}`);
console.log(`مواد بوحدات تجزئة: ${s.with_retail_units} (غير معروف العدد: ${s.retail_unknown})`);
console.log(`بلا تاريخ انتهاء: ${s.without_expiry}، بلا كلفة: ${s.without_cost}، سعر البيع أقل من الكلفة: ${s.below_cost}`);
if (mapped.issues.length) {
  console.log(`صفوف لن تُستورد: ${mapped.issues.length}`);
  for (const i of mapped.issues.slice(0, 20)) console.log(`  السطر ${i.line}: ${i.problem} (${i.code || '—'} ${i.name || ''})`);
}

const sales = salesFile ? mapSalesLines(readXlsxRows(readFileSync(salesFile))) : null;
if (sales) {
  const codes = new Set(mapped.items.map((i) => i.code));
  const retail = new Set(mapped.items.filter((i) => i.per_box > 1).map((i) => i.code));
  console.log(`\nكشف المبيعات: ${sales.lines} سطراً`);
  console.log(`أسماء علمية: ${new Set(sales.scientific.values()).size}، تخص ${[...sales.scientific.keys()].filter((c) => codes.has(c)).length} مادة من الكشف`);
  console.log(`أسعار وحدة تجزئة فعلية: ${[...sales.unitPrices.keys()].filter((c) => retail.has(c)).length} مادة من ${retail.size}`);
}

if (!apply) {
  console.log('\nهذه معاينة فقط ولم يتغير شيء. أضف --apply لتنفيذ الاستيراد.');
  process.exit(0);
}

const db = openDb();
const result = importItems(db, mapped.items);
console.log(`\nاستُوردت ${result.inserted} مادة.`);
if (result.skipped.length) {
  console.log(`تُخطيت ${result.skipped.length} مادة رمزها موجود مسبقاً:`);
  for (const sk of result.skipped.slice(0, 20)) console.log(`  ${sk.code} ${sk.name}`);
}

if (sales) {
  const e = enrichFromSales(db, sales);
  console.log(`أُضيف ${e.scientific_names} اسماً علمياً ورُبطت ${e.items_linked} مادة، وحُدّث سعر الوحدة لـ ${e.unit_prices} مادة.`);
}
