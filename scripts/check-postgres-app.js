import { randomBytes, createHash } from 'node:crypto';
import { openDb } from '../server/db.js';
import { createApp } from '../server/index.js';

if (process.env.REPLIT_DEPLOYMENT) throw new Error('This read-only API check is development-only.');
const db = openDb();
if (db.dialect !== 'postgres') throw new Error('PostgreSQL is required.');
const { server } = createApp(db);
let begun = false;
try {
  // A temporary session is visible only on this connection and is always
  // rolled back. No imported administrator password is changed or read.
  db.exec('BEGIN');
  begun = true;
  const user = db.prepare("SELECT id FROM users WHERE role = 'admin' AND is_active = 1 ORDER BY id LIMIT 1").get();
  if (!user) throw new Error('No active administrator was imported.');
  const token = randomBytes(32).toString('hex');
  db.prepare("INSERT INTO sessions (token, user_id, expires_at) VALUES (?, ?, datetime('now', '+1 day'))")
    .run(createHash('sha256').update(token).digest('hex'), user.id);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  const request = async (path) => {
    const result = await fetch(base + path, { headers: { cookie: `sid=${token}` } });
    const body = await result.json();
    if (!result.ok) throw new Error(`API check failed: ${path} (${result.status})`);
    return body;
  };
  const paths = [
    '/api/me', '/api/lookups', '/api/items', '/api/items?stock=low&q=a', '/api/items/summary',
    '/api/documents', '/api/sales/today', '/api/alerts', '/api/dashboard', '/api/ai/status',
    '/api/stocktake/lots', '/api/stocktake/random', '/api/suppliers/duplicates', '/api/retail-items',
    '/api/cash/meta', '/api/cash/vouchers', '/api/cash/drawer', '/api/accounts/payables',
    '/api/accounts/receivables', '/api/cheques', '/api/insurance/companies', '/api/patients',
    '/api/loyalty/settings', '/api/insurance/unclaimed', '/api/insurance/claims',
    '/api/accounting/accounts', '/api/accounting/trial', '/api/accounting/ledger?account=1101',
    '/api/accounting/statements', '/api/accounting/journal', '/api/jofotara/settings', '/api/users',
    '/api/offline/catalog',
  ];
  const item = db.prepare('SELECT id FROM items ORDER BY id LIMIT 1').get();
  const document = db.prepare('SELECT id FROM documents ORDER BY id LIMIT 1').get();
  const supplier = db.prepare('SELECT id FROM suppliers ORDER BY id LIMIT 1').get();
  if (item) paths.push(`/api/items/${item.id}`, `/api/items/${item.id}/movements`);
  if (document) paths.push(`/api/documents/${document.id}`);
  if (supplier) paths.push(`/api/accounts/statement?kind=supplier&supplier_id=${supplier.id}`);
  const reports = await request('/api/reports');
  for (const report of reports) paths.push(`/api/reports/${report.key}?from=2000-01-01&to=2099-12-31`);
  for (const path of paths) await request(path);
  console.log(JSON.stringify({ success: true, apiChecks: paths.length, reports: reports.length, importedDataUnchanged: true }));
} finally {
  if (server.listening) await new Promise((resolve) => server.close(resolve));
  if (begun) db.exec('ROLLBACK');
  db.close();
}
