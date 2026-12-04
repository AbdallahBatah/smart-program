// اختبارات الأمان: قفل الإعداد، الصلاحيات، الطلبات من مواقع أخرى، تسريب المفاتيح، مسارات الملفات.
import test from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../server/db.js';
import { createApp } from '../server/index.js';

async function start(env = {}) {
  const db = openDb(':memory:');
  const { server } = createApp(db, { env });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://localhost:${server.address().port}`;
  const call = async (method, path, body, headers = {}) => {
    const res = await fetch(base + path, { method, headers: { 'Content-Type': 'application/json', ...headers }, body: body ? JSON.stringify(body) : undefined });
    return { status: res.status, body: await res.json().catch(() => null), headers: res.headers };
  };
  return { db, base, call, close: () => new Promise((r) => server.close(r)) };
}
const cookieOf = (r) => r.headers.get('set-cookie').split(';')[0];

test('على Replit: لا بيانات قبل إنشاء المدير، ورمز الإعداد مطلوب إن وُضع', async () => {
  const { call, close } = await start({ REPL_ID: 'x', SETUP_CODE: 'code-123' });
  try {
    assert.equal((await call('GET', '/api/items')).status, 401);
    assert.equal((await call('GET', '/api/me')).body.setup_required, true);
    assert.equal((await call('POST', '/api/setup', { username: 'admin', name: 'م', password: 'secret12' })).status, 403);
    const ok = await call('POST', '/api/setup', { username: 'Admin', name: 'م', password: 'secret12', setup_code: 'code-123' });
    assert.equal(ok.status, 200);
    assert.equal((await call('POST', '/api/setup', { username: 'other', name: 'م', password: 'secret12', setup_code: 'code-123' })).status, 403);
    assert.equal((await call('GET', '/api/items', null, { cookie: cookieOf(ok) })).status, 200);
    assert.equal((await call('POST', '/api/login', { username: 'ADMIN', password: 'secret12' })).status, 200);
  } finally { await close(); }
});

test('الصلاحيات، الطلبات من موقع آخر، والمفتاح السري لا يخرج', async () => {
  const { call, db, base, close } = await start({});
  try {
    const admin = cookieOf(await call('POST', '/api/setup', { username: 'admin', name: 'م', password: 'secret12' }));
    assert.equal((await call('POST', '/api/users', { username: 'cash1', name: 'ك', password: 'secret12', role: 'cashier' }, { cookie: admin, origin: 'https://evil.example' })).status, 403);
    assert.equal((await call('POST', '/api/users', { username: 'cash1', name: 'ك', password: 'secret12', role: 'cashier' }, { cookie: admin, origin: base })).status, 200);
    const cashier = cookieOf(await call('POST', '/api/login', { username: 'cash1', password: 'secret12' }));
    for (const [m, p] of [['GET', '/api/users'], ['GET', '/api/backup'], ['GET', '/api/reports'], ['POST', '/api/purchases'], ['PUT', '/api/settings'], ['PUT', '/api/jofotara/settings'], ['GET', '/api/accounting/trial'], ['DELETE', '/api/documents/1']]) {
      assert.equal((await call(m, p, m === 'GET' ? null : {}, { cookie: cashier })).status, 403, `${m} ${p}`);
    }
    await call('PUT', '/api/jofotara/settings', { client_id: 'cid', secret: 'TOPSECRETVALUE', income_source: '1', tin: '1', name: 'n' }, { cookie: admin });
    assert.ok(!JSON.stringify((await call('GET', '/api/jofotara/settings', null, { cookie: admin })).body).includes('TOPSECRETVALUE'));
    // رمز الجلسة لا يُحفظ كما هو في القاعدة
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM sessions WHERE token = ?').get(admin.split('=')[1]).n, 0);
    if (db.dialect === 'postgres') {
      assert.equal((await call('GET', '/api/backup', null, { cookie: admin })).status, 410);
    } else {
    const backup = Buffer.from(await (await fetch(base + '/api/backup', { headers: { cookie: admin } })).arrayBuffer());
    assert.ok(backup.subarray(0, 6).toString() === 'SQLite');
    const { DatabaseSync } = await import('node:sqlite');
    const { writeFileSync, rmSync } = await import('node:fs');
    writeFileSync('/tmp/_backup_test.db', backup);
    const copy = new DatabaseSync('/tmp/_backup_test.db');
    assert.equal(copy.prepare('SELECT COUNT(*) AS n FROM sessions').get().n, 0);
    copy.close(); rmSync('/tmp/_backup_test.db');
    }
    for (let i = 0; i < 6; i++) await call('POST', '/api/login', { username: 'admin', password: 'bad' + i });
    assert.equal((await call('POST', '/api/login', { username: 'admin', password: 'secret12' })).status, 429);
  } finally { await close(); }
});

test('الملفات الثابتة لا تخرج من مجلد الواجهة، ورؤوس الأمان موجودة', async () => {
  const { base, close } = await start({});
  try {
    for (const p of ['/..%2f..%2fpackage.json', '/%2e%2e/%2e%2e/server/index.js', '/js/..%5c..%5cpackage.json', '/%E0%A4%A', '/..%2fdata%2fpharmacy.db']) {
      const text = await (await fetch(base + p)).text();
      assert.ok(!text.includes('"scripts"') && !text.includes('createApp') && !text.startsWith('SQLite'), p);
    }
    const res = await fetch(base + '/');
    assert.equal(res.headers.get('x-content-type-options'), 'nosniff');
    assert.match(res.headers.get('content-security-policy'), /script-src 'self'/);
  } finally { await close(); }
});
