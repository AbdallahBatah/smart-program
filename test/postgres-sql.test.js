import test from 'node:test';
import assert from 'node:assert/strict';
import { translateSql } from '../server/postgres/sql.js';

test('PostgreSQL translation keeps bound values separate and does not rewrite string literals', () => {
  const sql = "SELECT 'LIKE ? :name datetime(''now'')' AS sample FROM items WHERE name LIKE :name OR code = :name";
  const result = translateSql(sql, [{ name: "x'); DELETE FROM users; --" }]);
  assert.equal(result.values.length, 1);
  assert.match(result.text, /'LIKE \? :name datetime\(''now''\)'/);
  assert.match(result.text, /name ILIKE \$1 OR code = \$1/);
  assert.ok(!result.text.includes('DELETE FROM users'));
});

test('PostgreSQL translation binds named parameters before applying case-insensitive equality', () => {
  const result = translateSql('SELECT id FROM users WHERE username = :name COLLATE NOCASE', [{ name: 'Admin' }]);
  assert.deepEqual(result.values, ['Admin']);
  assert.match(result.text, /LOWER\(CAST\(username AS text\)\) = LOWER\(CAST\(\$1 AS text\)\)/);
  assert.ok(!result.text.includes(':name'));
});

test('PostgreSQL translation preserves nullable equality and SQLite ignore semantics', () => {
  assert.equal(translateSql("SELECT 'IS $1' AS sample").text, "SELECT 'IS $1' AS sample");
  assert.match(translateSql('SELECT ? IS NULL AS empty', [null]).text, /CAST\(\$1 AS text\) IS NULL/);
  assert.match(translateSql('SELECT id FROM lots WHERE expiry IS ?', [null]).text, /IS NOT DISTINCT FROM \$1/);
  assert.match(translateSql('SELECT id FROM items WHERE id IS NOT ?', [null]).text, /IS DISTINCT FROM \$1/);
  assert.match(translateSql('INSERT OR IGNORE INTO shelves (name) VALUES (?)', ['A']).text, /ON CONFLICT DO NOTHING$/);
});

test('PostgreSQL translation distinguishes scalar MAX from aggregation and types date parameters as text', () => {
  const result = translateSql("SELECT MAX(1, strips_per_box), MAX(id), julianday(:today), date(:today, '+10 days') FROM items", [{ today: '2026-12-04' }]);
  assert.match(result.text, /GREATEST\(1, strips_per_box\)/);
  assert.match(result.text, /MAX\(id\)/);
  assert.match(result.text, /CAST\(CAST\(\$1 AS text\) AS timestamp\)/);
  assert.deepEqual(result.values, ['2026-12-04']);
});
