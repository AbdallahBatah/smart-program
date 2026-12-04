import { audit, getSetting, tx } from '../db.js';

// يُدخل السجلات المحوَّلة من كشف المواد كمواد مع رصيد افتتاحي (تشغيلة واحدة لكل مادة).
// المواد التي رمزها موجود مسبقاً تُتخطى ولا تُعدَّل.
export function importItems(db, items, { user = 'استيراد' } = {}) {
  const idCache = new Map();
  const lookup = (table, name) => {
    if (!name) return null;
    const key = `${table}:${name}`;
    if (!idCache.has(key)) {
      db.prepare(`INSERT OR IGNORE INTO ${table} (name) VALUES (?)`).run(name);
      idCache.set(key, db.prepare(`SELECT id FROM ${table} WHERE name = ?`).get(name).id);
    }
    return idCache.get(key);
  };
  const taxId = (pct) => {
    const key = `tax:${pct}`;
    if (!idCache.has(key)) {
      let row = db.prepare('SELECT id FROM tax_rates WHERE rate_pct = ?').get(pct);
      if (!row) {
        const { lastInsertRowid } = db
          .prepare("INSERT INTO tax_rates (name, rate_pct, margin_pct, price_method) VALUES (?, ?, 0, 'none')")
          .run(`ضريبة ${pct}%`, pct);
        row = { id: Number(lastInsertRowid) };
      }
      idCache.set(key, row.id);
    }
    return idCache.get(key);
  };

  const result = { inserted: 0, skipped: [] };
  tx(db, () => {
    const exists = db.prepare('SELECT 1 FROM items WHERE code = ? UNION SELECT 1 FROM item_barcodes WHERE barcode = ?');
    const insertItem = db.prepare(`INSERT INTO items
      (code, name, category_id, shelf_id, supplier_id, tax_id, cost_fils, sale_fils, strips_per_box, pills_per_strip,
       pill_fils, reorder_level, has_expiry, retail_unit_unknown)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?, ?, ?, ?)`);
    const insertLot = db.prepare(
      "INSERT INTO lots (item_id, expiry, cost_fils, sale_fils, qty_base, source_type) VALUES (?, ?, ?, ?, ?, 'opening')"
    );
    for (const it of items) {
      if (exists.get(it.code, it.code)) {
        result.skipped.push({ code: it.code, name: it.name, problem: 'الرمز موجود مسبقاً' });
        continue;
      }
      const { lastInsertRowid } = insertItem.run(
        it.code, it.name, lookup('categories', it.category), lookup('shelves', it.shelf), lookup('suppliers', it.supplier),
        taxId(it.tax_pct), it.cost_fils, it.sale_fils, it.per_box, it.unit_fils, it.reorder_level,
        it.expiry ? 1 : 0, it.per_box > 1 ? 1 : 0
      );
      if (it.qty_base > 0) insertLot.run(lastInsertRowid, it.expiry, it.cost_fils, it.sale_fils, it.qty_base);
      result.inserted++;
    }
    audit(db, { user, entity: 'items', action: 'import', after: { inserted: result.inserted, skipped: result.skipped.length } });
  });
  // الكود الداخلي التالي يبقى كما هو: توليد الكود يتخطى أي رمز مستخدم.
  result.next_item_code = getSetting(db, 'next_item_code');
  return result;
}
