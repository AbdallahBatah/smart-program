import test from 'node:test';
import assert from 'node:assert/strict';
import { decodeNumber, decodeDate, readOracleDump } from '../server/import/oradump.js';

const bytes = (...b) => Buffer.from(b);

test('أرقام Oracle: صحيحة، كسور، سالبة، وصفر', () => {
  assert.equal(decodeNumber(bytes(0x80)), 0);
  assert.equal(decodeNumber(bytes(0xc1, 0x02)), 1);
  assert.equal(decodeNumber(bytes(0xc2, 0x02, 0x05)), 104);
  assert.equal(decodeNumber(bytes(0xc1, 0x06, 0x18)), 5.23); // 5.23
  assert.equal(decodeNumber(bytes(0xc0, 0x02)), 0.01);
  assert.equal(decodeNumber(bytes(0xbf, 0x0b)), 0.001); // وحدة تجزئة
  assert.equal(decodeNumber(bytes(0x3e, 0x64, 0x66)), -1);
});

test('تاريخ Oracle', () => {
  assert.equal(decodeDate(bytes(120, 126, 12, 4, 20, 36, 5)), '2026-12-04 19:35:04');
  assert.equal(decodeDate(bytes(1, 2)), null);
});

test('قراءة جدول من نسخة احتياطية: نص عربي ورقم وتاريخ وحقل فارغ', () => {
  const u16 = (n) => bytes(n & 0xff, n >> 8);
  const field = (buf) => Buffer.concat([u16(buf.length), buf]);
  const name = Buffer.from([0xcf, 0xe6, 0xc7, 0xc1]); // «دواء» بترميز Windows-1256
  const dump = Buffer.concat([
    Buffer.from('\x03\x020EXPORT:V11.01.00\nDSMART\n'),
    Buffer.from('INSERT INTO "ITEMS" ("ITEMNAME", "SALEPRICE", "LASTUPDATE", "NOTES") VALUES (:1, :2, :3, :4)\n'),
    u16(4),
    u16(1), u16(200), u16(0x0230), u16(1), // VARCHAR2
    u16(2), u16(22), // NUMBER
    u16(12), u16(7), // DATE
    u16(1), u16(100), u16(0x0230), u16(1),
    u16(0), u16(0),
    field(name), field(bytes(0xc1, 0x06, 0x18)), field(bytes(120, 126, 12, 4, 1, 1, 1)), u16(0xfffe), u16(0),
    u16(0xffff), Buffer.from('\n'),
  ]);
  const rows = readOracleDump(dump).get('ITEMS');
  assert.deepEqual(rows, [{ ITEMNAME: 'دواء', SALEPRICE: 5.23, LASTUPDATE: '2026-12-04 00:00:00', NOTES: null }]);
  assert.throws(() => readOracleDump(Buffer.from('not a dump')), /ليس نسخة احتياطية/);
});
