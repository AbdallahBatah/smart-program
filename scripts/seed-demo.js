// بيانات تجريبية للتجربة فقط: npm run seed:demo
// تُضاف إلى قاعدة فارغة، ولا تعمل إذا كانت القاعدة تحتوي مواداً.
import { openDb, tx } from '../server/db.js';
import { suggestRetailPrices } from '../public/js/pricing.js';

const db = openDb();
if (db.prepare('SELECT COUNT(*) AS n FROM items').get().n > 0) {
  console.log('القاعدة تحتوي مواداً. لم تُضف البيانات التجريبية.');
  process.exit(0);
}

const idOf = (table, name) => {
  db.prepare(`INSERT OR IGNORE INTO ${table} (name) VALUES (?)`).run(name);
  return db.prepare(`SELECT id FROM ${table} WHERE name = ?`).get(name).id;
};

// [الاسم، الباركود، العلمي، التصنيف، الرف، المورد، الضريبة، التكلفة، البيع، أشرطة، حبات، حد الطلب، رصيد بالعلب، انتهاء]
const rows = [
  ['VOLTFAST 50MG 30SACHETS', '6251617002435', 'Diclofenac Potassium', 'أدوية', 'A1', 'مستودع أدوية حسام النمر', 2, 3990, 5230, 1, 30, 3, 6, '2028-02-01'],
  ['PROSCAR (5MG) (28 TAB)', '6251623000340', 'Finasteride', 'أدوية', 'A2', 'شركة عمان للأدوية والتجارة', 2, 7270, 9530, 2, 14, 2, 1, '2026-11-11'],
  ['HI-DEE (50000 IU) (8 CAP)', '6251653220404', 'Cholecalciferol', 'مكملات', 'B1', 'مستودع درب العافية', 2, 4860, 6380, 1, 8, 4, 9.5, '2028-08-01'],
  ['IBUGESIC SUSP (100MG) (100 ML)', '6251107081018', 'Ibuprofen', 'أدوية', 'A3', 'مستودع أدوية حسام النمر', 2, 870, 1140, 1, 1, 5, 10, '2029-11-01'],
  ['AMOCLAN BID SUSP (600 MG) (75ML)', '6251065019412', 'Amoxicillin + Clavulanic Acid', 'أدوية', 'A3', 'شركة عمان للأدوية والتجارة', 2, 3730, 4890, 1, 1, 2, 0, null],
  ['VOTREX 75 MG/3 ML HOSPITAL BOX', '6251065002544', 'Diclofenac Sodium', 'أدوية', 'A1', 'شركة عمان للأدوية والتجارة', 2, 33050, 43320, 1, 100, 1, 1, '2029-05-01'],
  ['SIMILAC GOLD 3 800G', '5099864019032', null, 'أطفال', 'C1', 'مستودع أدوية حسام النمر', 1, 12730, 14000, 1, 1, 2, 5, '2028-02-28'],
  ['SAHHA RICE (250 MG)', '6253002801647', null, 'مكملات', 'B2', 'مستودع درب العافية', 1, 2250, 2500, 1, 1, 0, 2, '2027-07-01'],
  ['NIVEA CREAM (60ML)', '42164104', null, 'تجميل وعناية', 'D1', 'عصام درويش', 3, 900, 1500, 1, 1, 6, 5, '2028-08-30'],
  ['DETTOL SOAP ORIGINAL 125GM', '50158980', null, 'تجميل وعناية', 'D1', 'عصام درويش', 3, 500, 800, 1, 1, 6, 6, '2028-01-06'],
  ['VEET HAIR REMOVAL CREAM DRY SKIN', '5000309002755', null, 'تجميل وعناية', 'D2', 'عصام درويش', 3, 1750, 3000, 1, 1, 0, 2, '2028-07-30'],
  ['DIGITAL PERSONAL SCALE', '6908635496400', null, 'مستلزمات', 'E1', 'عصام درويش', 3, 3500, 6000, 1, 1, 1, 3, null],
];

tx(db, () => {
  let code = 20000001;
  const insert = db.prepare(`INSERT INTO items
    (code, name, scientific_id, category_id, shelf_id, supplier_id, tax_id, cost_fils, sale_fils,
     strips_per_box, pills_per_strip, strip_fils, pill_fils, reorder_level, has_expiry)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`);
  for (const [name, barcode, sci, cat, shelf, sup, tax, cost, sale, strips, pills, reorder, stock, expiry] of rows) {
    const retail = suggestRetailPrices(sale, strips, pills);
    const { lastInsertRowid } = insert.run(
      String(code++), name, sci ? idOf('scientific_names', sci) : null, idOf('categories', cat), idOf('shelves', shelf),
      idOf('suppliers', sup), tax, cost, sale, strips, pills, retail.strip_fils, retail.pill_fils, reorder, expiry ? 1 : 0
    );
    db.prepare('INSERT INTO item_barcodes (item_id, barcode) VALUES (?, ?)').run(lastInsertRowid, barcode);
    if (stock > 0) {
      db.prepare('INSERT INTO lots (item_id, expiry, cost_fils, sale_fils, qty_base, source_type) VALUES (?, ?, ?, ?, ?, ?)')
        .run(lastInsertRowid, expiry, cost, sale, Math.round(stock * strips * pills), 'demo');
    }
  }
  db.prepare("UPDATE settings SET value = ? WHERE key = 'next_item_code'").run(String(code));
});

console.log(`أُضيفت ${rows.length} مادة تجريبية.`);
