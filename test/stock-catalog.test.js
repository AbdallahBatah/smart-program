import test from 'node:test';
import assert from 'node:assert/strict';
import { openDb, tx } from '../server/db.js';
import { loadStockCatalog } from '../server/stock-catalog.js';
import { loadItem } from '../server/routes/items.js';

test('Bulk offline catalogue matches item details, including alternatives and positive lots', () => {
  const db = openDb(':memory:');
  try {
    const science = Number(db.prepare('INSERT INTO scientific_names (name) VALUES (?)').run('catalog-science').lastInsertRowid);
    const insert = db.prepare(`INSERT INTO items (code, name, tax_id, scientific_id, cost_fils, sale_fils, strips_per_box, pills_per_strip, is_active)
      VALUES (?, ?, 1, ?, 1000, 2000, 2, 5, ?)`);
    const make = (name, scientific, active = 1) => Number(insert.run(name, name, scientific, active).lastInsertRowid);
    const a = make('catalog-A', science);
    const b = make('catalog-B-inactive-peer', science, 0);
    const c = make('catalog-C-manual-peer', null);
    const d = make('catalog-D-excluded-peer', science);
    const e = make('catalog-E-no-science', null);
    const f = make('catalog-F-no-stock', null);
    const lot = db.prepare('INSERT INTO lots (item_id, expiry, cost_fils, sale_fils, qty_base) VALUES (?, ?, 1000, 2000, ?)');
    lot.run(a, null, 4);
    lot.run(a, '2099-01-01', 23);
    lot.run(a, '2098-01-01', -2);
    lot.run(b, '2099-01-01', 10);
    lot.run(e, '2020-01-01', 7);
    db.prepare('INSERT INTO item_barcodes (item_id, barcode) VALUES (?, ?)').run(a, 'catalog-barcode-2');
    db.prepare('INSERT INTO item_barcodes (item_id, barcode) VALUES (?, ?)').run(a, 'catalog-barcode-1');
    db.prepare("INSERT INTO item_alternatives (item_id, alt_item_id, kind) VALUES (?, ?, 'include')").run(c, a);
    db.prepare("INSERT INTO item_alternatives (item_id, alt_item_id, kind) VALUES (?, ?, 'exclude')").run(a, d);
    const rows = loadStockCatalog(db);
    assert.deepEqual(rows.map((row) => row.id).sort((x, y) => x - y), [a, e]);
    for (const row of rows) assert.deepEqual(row, loadItem(db, row.id));
    assert.ok(rows.find((row) => row.id === a).alternatives.some((row) => row.id === b));
    assert.ok(!rows.some((row) => row.id === f));
  } finally { db.close(); }
});

test('Offline catalogue query count stays constant as the stock list grows', () => {
  const db = openDb(':memory:');
  try {
    let count = 0;
    const measured = { prepare(sql) {
      const statement = db.prepare(sql);
      return { all(...args) { count++; return statement.all(...args); } };
    } };
    const item = db.prepare("INSERT INTO items (code, name, tax_id, cost_fils, sale_fils) VALUES (?, ?, 1, 1000, 2000)");
    const lot = db.prepare('INSERT INTO lots (item_id, cost_fils, sale_fils, qty_base) VALUES (?, 1000, 2000, 10)');
    const add = (i) => lot.run(Number(item.run(`catalog-${i}`, `catalog-${i}`).lastInsertRowid));
    add(0);
    assert.equal(loadStockCatalog(measured).length, 1);
    const initial = count;
    count = 0;
    tx(db, () => { for (let i = 1; i < 120; i++) add(i); });
    assert.equal(loadStockCatalog(measured).length, 120);
    assert.equal(count, initial);
    assert.equal(count, 5);
  } finally { db.close(); }
});

test('Empty offline stock returns no items with one query', () => {
  const db = openDb(':memory:');
  try { assert.deepEqual(loadStockCatalog(db), []); } finally { db.close(); }
});
