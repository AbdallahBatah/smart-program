import { LIST_SQL, stockText, withStock } from './routes/items.js';

const STOCK_IDS = `SELECT catalog_item.id FROM items catalog_item
  WHERE catalog_item.is_active = 1
    AND EXISTS (SELECT 1 FROM lots catalog_lot WHERE catalog_lot.item_id = catalog_item.id AND catalog_lot.qty_base > 0)`;

function append(map, key, value) {
  if (!map.has(key)) map.set(key, []);
  map.get(key).push(value);
}

// Match loadItem's offline contract with a fixed number of reads instead of
// loading each item's tax, scientific name, barcodes, lots, and peers separately.
export function loadStockCatalog(db) {
  const items = db.prepare(`
    SELECT i.*, t.rate_pct AS tax_pct, sn.name AS scientific_name
    FROM items i LEFT JOIN tax_rates t ON t.id = i.tax_id
    LEFT JOIN scientific_names sn ON sn.id = i.scientific_id
    WHERE i.id IN (${STOCK_IDS}) ORDER BY i.id
  `).all();
  if (!items.length) return [];

  const lotsByItem = new Map();
  for (const row of db.prepare(`
    SELECT item_id, id, expiry, cost_fils, sale_fils, qty_base, created_at FROM lots
    WHERE qty_base > 0 AND item_id IN (${STOCK_IDS})
    ORDER BY item_id, expiry IS NULL, expiry, id
  `).all()) {
    const { item_id, ...lot } = row;
    append(lotsByItem, item_id, lot);
  }
  const barcodesByItem = new Map();
  for (const row of db.prepare(`
    SELECT item_id, barcode FROM item_barcodes WHERE item_id IN (${STOCK_IDS}) ORDER BY id
  `).all()) append(barcodesByItem, row.item_id, row.barcode);

  const manualByItem = new Map();
  for (const row of db.prepare(`
    SELECT item_id, alt_item_id, kind FROM item_alternatives
    WHERE item_id IN (${STOCK_IDS}) OR alt_item_id IN (${STOCK_IDS})
  `).all()) {
    append(manualByItem, row.item_id, { other: row.alt_item_id, kind: row.kind });
    append(manualByItem, row.alt_item_id, { other: row.item_id, kind: row.kind });
  }

  const summaryById = new Map();
  const scienceGroups = new Map();
  const order = new Map();
  const summaries = db.prepare(`
    SELECT source_item.scientific_id, summary.*
    FROM (${LIST_SQL}) summary JOIN items source_item ON source_item.id = summary.id
    WHERE source_item.scientific_id IN (SELECT scientific_id FROM items WHERE id IN (${STOCK_IDS}))
       OR source_item.id IN (SELECT item_id FROM item_alternatives UNION SELECT alt_item_id FROM item_alternatives)
    ORDER BY summary.name, summary.id
  `).all();
  for (const row of summaries) {
    const { scientific_id, ...fields } = row;
    const summary = withStock(fields);
    summaryById.set(row.id, summary);
    order.set(row.id, order.size);
    if (scientific_id) append(scienceGroups, scientific_id, summary);
  }

  return items.map((item) => {
    const lots = lotsByItem.get(item.id) || [];
    const perBox = Math.max(1, item.strips_per_box) * Math.max(1, item.pills_per_strip);
    const qty_base = lots.reduce((sum, lot) => sum + lot.qty_base, 0);
    const manual = manualByItem.get(item.id) || [];
    const included = new Set(manual.filter((row) => row.kind === 'include').map((row) => row.other));
    const excluded = new Set(manual.filter((row) => row.kind === 'exclude').map((row) => row.other));
    const candidates = new Map((scienceGroups.get(item.scientific_id) || [])
      .filter((row) => row.id !== item.id).map((row) => [row.id, row]));
    for (const id of included) {
      if (summaryById.has(id)) candidates.set(id, summaryById.get(id));
    }
    const alternatives = [...candidates.values()]
      .sort((a, b) => order.get(a.id) - order.get(b.id))
      .map((row) => ({ ...row, source: included.has(row.id) ? 'manual' : 'auto', excluded: excluded.has(row.id) && !included.has(row.id) }));
    return {
      ...item,
      tax_pct: item.tax_pct ?? 0,
      barcodes: barcodesByItem.get(item.id) || [],
      lots: lots.map((lot) => ({ ...lot, qty_boxes: lot.qty_base / perBox, qty_text: stockText(lot.qty_base, perBox) })),
      qty_base,
      stock_boxes: qty_base / perBox,
      stock_text: stockText(qty_base, perBox),
      alternatives,
    };
  });
}
