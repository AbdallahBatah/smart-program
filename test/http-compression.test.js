import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer, get } from 'node:http';
import { gunzipSync } from 'node:zlib';
import { sendJson } from '../server/http.js';

test('Large JSON is compressed only when the client accepts gzip, without changing its contents', async () => {
  const data = { rows: Array.from({ length: 2000 }, (_, id) => ({ id, name: 'مادة اختبار' })) };
  const server = createServer((req, res) => sendJson(res, 200, req.url === '/small' ? { ok: true } : data));
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const request = (path, encoding) => new Promise((resolve, reject) => {
    get({ hostname: '127.0.0.1', port: server.address().port, path, headers: { 'Accept-Encoding': encoding } }, (res) => {
      const chunks = [];
      res.on('data', (chunk) => chunks.push(chunk));
      res.on('end', () => resolve({ headers: res.headers, body: Buffer.concat(chunks) }));
      res.on('error', reject);
    }).on('error', reject);
  });
  try {
    const compressed = await request('/large', 'br, gzip');
    assert.equal(compressed.headers['content-encoding'], 'gzip');
    assert.equal(compressed.headers.vary, 'Accept-Encoding');
    assert.equal(compressed.headers['cache-control'], 'no-store');
    assert.deepEqual(JSON.parse(gunzipSync(compressed.body)), data);
    const plain = await request('/large', 'gzip;q=0, identity');
    assert.equal(plain.headers['content-encoding'], undefined);
    assert.deepEqual(JSON.parse(plain.body), data);
    assert.ok(compressed.body.length < plain.body.length / 4);
    const small = await request('/small', 'gzip');
    assert.equal(small.headers['content-encoding'], undefined);
    assert.deepEqual(JSON.parse(small.body), { ok: true });
  } finally { await new Promise((resolve) => server.close(resolve)); }
});
