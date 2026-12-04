// استيراد «كشف المواد» من Smart Pharmacy كمواد مع رصيد افتتاحي.
//   معاينة بلا تغيير:  npm run import:items -- "كشف المواد.xlsx"
//   تنفيذ الاستيراد:    npm run import:items -- "كشف المواد.xlsx" --apply
import { readFileSync } from 'node:fs';
import { openDb } from '../server/db.js';
import { readXlsxRows } from '../server/import/xlsx.js';
import { mapSmartPharmacyRows, summarize } from '../server/import/smart-pharmacy.js';
import { importItems } from '../server/import/apply.js';

const args = process.argv.slice(2);
const file = args.find((a) => !a.startsWith('--'));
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

if (!apply) {
  console.log('\nهذه معاينة فقط ولم يتغير شيء. أضف --apply لتنفيذ الاستيراد.');
  process.exit(0);
}

const result = importItems(openDb(), mapped.items);
console.log(`\nاستُوردت ${result.inserted} مادة.`);
if (result.skipped.length) {
  console.log(`تُخطيت ${result.skipped.length} مادة رمزها موجود مسبقاً:`);
  for (const sk of result.skipped.slice(0, 20)) console.log(`  ${sk.code} ${sk.name}`);
}
