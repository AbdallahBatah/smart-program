import { createServer } from 'node:http';
import { dirname, join } from 'node:path';
import { existsSync, mkdirSync, readdirSync, unlinkSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { openDb } from './db.js';
import { createRouter, HttpError, sendJson, serveStatic } from './http.js';
import { registerLookups } from './routes/lookups.js';
import { registerItems } from './routes/items.js';
import { registerDocuments } from './routes/documents.js';
import { registerVouchers } from './routes/vouchers.js';
import { registerAi } from './routes/ai.js';
import { registerImport } from './routes/import.js';
import { registerReports } from './routes/reports.js';
import { registerStock } from './routes/stock.js';
import { registerCash } from './routes/cash.js';
import { registerAccounts } from './routes/accounts.js';
import { registerInsurance } from './routes/insurance.js';
import { registerAccounting } from './routes/accounting.js';
import { registerJofotara } from './routes/jofotara.js';
import { registerOffline } from './routes/offline.js';
import { registerInsights } from './routes/insights.js';
import { registerCommission } from './routes/commission.js';
import { registerSync, registerSyncClient, createSyncClient, isMirror } from './sync.js';
import { randomBytes } from 'node:crypto';
import { createAuth } from './auth.js';
import { requestContext, hideCost } from './context.js';
import { timingSafeEqual } from 'node:crypto';

const here = dirname(fileURLToPath(import.meta.url));
const publicDir = join(here, '..', 'public');

// aiOpts: لاستبدال fetch والمفتاح في الاختبارات.
export function createApp(db = openDb(), aiOpts = {}) {
  const router = createRouter();
  registerLookups(router, db);
  registerItems(router, db);
  registerDocuments(router, db);
  registerVouchers(router, db);
  registerAi(router, db, aiOpts);
  registerImport(router, db);
  registerReports(router, db);
  registerStock(router, db);
  registerCash(router, db);
  registerAccounts(router, db);
  registerInsurance(router, db);
  registerAccounting(router, db);
  registerJofotara(router, db, aiOpts);
  registerOffline(router, db, publicDir);
  registerInsights(router, db);
  registerCommission(router, db);
  const env = aiOpts.env || process.env;
  // رمز داخلي لتنفيذ طلبات المحاسب القادمة من الخادم على هذا الجهاز بالمسار العادي.
  const internalToken = randomBytes(32).toString('hex');
  const auth = createAuth(db, env, { internalToken });
  const syncServer = registerSync(router, db, env);
  auth.setInfo(syncServer.info);
  // عميل المزامنة يعمل على جهاز الصيدلية فقط (قاعدة محلية، وليس نسخة متابعة).
  const syncClient = !isMirror(env) && db.dialect !== 'postgres' ? createSyncClient(db, { getPort: () => server.address()?.port, internalToken, fetchImpl: aiOpts.syncFetch || fetch, log: (m) => console.log(m) }) : null;
  if (syncClient) registerSyncClient(router, db, syncClient);
  auth.register(router);

  // حماية بكلمة مرور: إن وُضع APP_PASSWORD في إعدادات التشغيل (Secrets) يطلب المتصفح كلمة المرور قبل فتح أي صفحة أو بيانات.
  const password = (aiOpts.env || process.env).APP_PASSWORD || '';
  const allowed = (req) => {
    if (!password) return true;
    const [scheme, token] = String(req.headers.authorization || '').split(' ');
    if (scheme !== 'Basic' || !token) return false;
    const given = Buffer.from(Buffer.from(token, 'base64').toString('utf8').split(':').slice(1).join(':'));
    const want = Buffer.from(password);
    return given.length === want.length && timingSafeEqual(given, want);
  };

  // رؤوس أمان على كل رد. لا نمنع العرض داخل إطار لأن معاينة Replit تعرض البرنامج في إطار.
  const CSP = "default-src 'self'; img-src 'self' data: blob:; style-src 'self' 'unsafe-inline'; script-src 'self'; connect-src 'self'; object-src 'none'; base-uri 'self'; form-action 'self'";
  // طلبات التعديل تُقبل من صفحات البرنامج نفسه فقط (حماية من الطلبات المزوّرة من مواقع أخرى).
  const sameOrigin = (req) => {
    const origin = req.headers.origin;
    if (!origin || origin === 'null') return !origin;
    let host;
    try { host = new URL(origin).host; } catch { return false; }
    return host === req.headers.host || host === String(req.headers['x-forwarded-host'] || '').split(',')[0].trim();
  };

  const server = createServer(async (req, res) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'same-origin');
    res.setHeader('Content-Security-Policy', CSP);
    if (req.headers['x-forwarded-proto'] === 'https') res.setHeader('Strict-Transport-Security', 'max-age=15552000');
    let url;
    try { url = new URL(req.url, 'http://localhost'); } catch { res.writeHead(400); return res.end(); }
    if (!url.pathname.startsWith('/api/sync/') && !allowed(req)) {
      res.writeHead(401, { 'WWW-Authenticate': 'Basic realm="Pharmacy", charset="UTF-8"', 'Content-Type': 'text/plain; charset=utf-8' });
      return res.end('كلمة المرور مطلوبة');
    }
    try {
      if (url.pathname.startsWith('/api/')) {
        const found = router.match(req.method, url.pathname);
        if (!found) throw new HttpError(404, 'المسار غير موجود');
        if (req.method !== 'GET' && !sameOrigin(req)) throw new HttpError(403, 'الطلب مرفوض: مصدره خارج البرنامج');
        const user = auth.authorize(req, req.method, url.pathname);
        // على نسخة المتابعة: إدخال المحاسب يُحفظ طلباً يُنفَّذ في الصيدلية، وأي تعديل آخر يُرفض.
        const queued = await requestContext.run({ user }, () => syncServer.mirrorWrite(req, url.pathname));
        if (queued) return sendJson(res, 202, queued);
        let result = await requestContext.run({ user }, () => found.handler({ req, res, params: found.params, query: url.searchParams }));
        // من لا يملك صلاحية رؤية الكلفة لا تصله في شاشات المواد والبيع وكشف الفواتير. شاشات المشتريات لها صلاحيتها.
        if (user && !user.permissions.includes('see_cost') && /^\/api\/(items|sales|documents|stocktake|alerts|offline)/.test(url.pathname)) result = hideCost(result);
        if (res.writableEnded) return; // المعالج أرسل الرد بنفسه (تنزيل ملف)
        if (req.method !== 'GET' && !url.pathname.startsWith('/api/sync')) syncClient?.nudge();
        return sendJson(res, 200, result);
      }
      if (req.method !== 'GET' && req.method !== 'HEAD') throw new HttpError(405, 'الطريقة غير مسموحة');
      if (serveStatic(res, publicDir, url.pathname)) return;
      // مسارات الواجهة تعيد الصفحة الرئيسية.
      if (!serveStatic(res, publicDir, '/index.html')) throw new HttpError(404, 'الصفحة غير موجودة');
    } catch (err) {
      if (err instanceof HttpError) {
        return sendJson(res, err.status, { error: err.message, field: err.field });
      }
      console.error(err);
      sendJson(res, 500, { error: 'حدث خطأ غير متوقع في الخادم' });
    }
  });
  return { server, db, syncClient };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const port = Number(process.env.PORT) || 3000;
  const { server, db, syncClient } = createApp();
  server.listen(port, '0.0.0.0', () => {
    console.log(`نظام الصيدلية يعمل على http://localhost:${port}`);
    console.log(`Database: ${db.dialect}; schema changes are not run at application startup.`);
    if (isMirror(process.env)) console.log('نسخة المتابعة: البيانات تصل من جهاز الصيدلية، والإدخال هنا للقيود والسندات فقط.');
    syncClient?.start();
    // نسخة احتياطية محلية يومية على جهاز الصيدلية (آخر 14 يوماً) في data/backups.
    if (db.dialect === 'sqlite' && !isMirror(process.env) && !process.env.REPL_ID) {
      const backup = () => {
        try {
          const dir = join(here, '..', 'data', 'backups');
          mkdirSync(dir, { recursive: true });
          const file = join(dir, `pharmacy-${new Date().toISOString().slice(0, 10)}.db`);
          if (!existsSync(file)) db.exec(`VACUUM INTO '${file.replace(/'/g, "''")}'`);
          for (const old of readdirSync(dir).filter((f) => /^pharmacy-\d{4}-\d{2}-\d{2}\.db$/.test(f)).sort().slice(0, -14)) unlinkSync(join(dir, old));
        } catch (err) { console.log(`تعذرت النسخة الاحتياطية المحلية: ${err.message}`); }
      };
      backup();
      setInterval(backup, 6 * 3600 * 1000).unref();
    }
    if (!process.env.APP_PASSWORD) console.log('تنبيه: البرنامج بلا كلمة مرور. أضف APP_PASSWORD في Secrets قبل إدخال بيانات حقيقية.');
  });
}
