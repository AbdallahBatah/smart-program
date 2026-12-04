// استيراد كامل من النسخة الاحتياطية لـ Smart Pharmacy (ملف .dmp من مجلد Backup).
//   معاينة بلا تغيير:  npm run import:dump -- LastHour3.dmp
//   تنفيذ الاستيراد:    npm run import:dump -- LastHour3.dmp --apply
// يعمل على قاعدة فارغة. لإعادة الاستيراد احذف data/pharmacy.db أولاً.
import { readFileSync } from 'node:fs';
import { openDb } from '../server/db.js';
import { prepareSmartDump, applySmartDump } from '../server/import/smart-dump.js';

const args = process.argv.slice(2);
const file = args.find((a) => !a.startsWith('--'));
const apply = args.includes('--apply');
if (!file) {
  console.error('حدد مسار النسخة الاحتياطية. مثال: npm run import:dump -- LastHour3.dmp');
  process.exit(1);
}

const LABEL = { purchase: 'فواتير مشتريات', stock_in: 'سندات إدخال', sale_return: 'مرتجعات بيع', sale: 'فواتير مبيعات', stock_out: 'سندات إخراج', purchase_return: 'مرتجعات شراء' };
const jod = (fils) => (fils / 1000).toFixed(3);

const prepared = prepareSmartDump(readFileSync(file));
const s = prepared.summary;
console.log(`المواد: ${s.items} (الفعّالة ${s.active_items})، باركودات إضافية: ${s.barcodes}`);
console.log(`الأسماء العلمية: ${s.scientific_names}، مربوطة بـ ${s.items_with_scientific} مادة`);
console.log(`مواد تُباع بالتجزئة: ${s.retail_items}، الموردون: ${s.suppliers}`);
console.log(`مواد لها رصيد: ${s.stock_items} في ${s.lots} تشغيلة، بقيمة ${jod(s.stock_value_fils)} دينار بالكلفة`);
console.log(`  رصيدها موزع على تواريخ الانتهاء الفعلية: ${s.items_with_exact_lots} مادة`);
console.log(`  رصيدها في تشغيلة واحدة (تعذّر التوزيع): ${s.items_with_single_lot} مادة`);
console.log(`أرشيف المستندات (${s.lines} سطراً):`);
for (const [type, d] of Object.entries(s.documents)) console.log(`  ${LABEL[type]}: ${d.count} بقيمة ${jod(d.total_fils)}`);

if (!apply) {
  console.log('\nهذه معاينة فقط ولم يتغير شيء. أضف --apply لتنفيذ الاستيراد.');
  process.exit(0);
}
try {
  applySmartDump(openDb(), prepared);
  console.log('\nتم الاستيراد. الأرقام الجديدة للسندات تكمل من حيث توقف البرنامج القديم.');
} catch (err) {
  console.error(`\nلم يتم الاستيراد: ${err.message}`);
  process.exit(1);
}
