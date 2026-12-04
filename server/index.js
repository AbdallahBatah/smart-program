import { createServer } from 'node:http';
import { dirname, join } from 'node:path';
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
import { createAuth } from './auth.js';
import { requestContext, hideCost } from './context.js';
import { timingSafeEqual } from 'node:crypto';

const publicDir = join(dirname(fileURLToPath(import.meta.url)), '..', 'public');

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
  const auth = createAuth(db);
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

  const server = createServer(async (req, res) => {
    const url = new URL(req.url, 'http://localhost');
    if (!allowed(req)) {
      res.writeHead(401, { 'WWW-Authenticate': 'Basic realm="Pharmacy", charset="UTF-8"', 'Content-Type': 'text/plain; charset=utf-8' });
      return res.end('كلمة المرور مطلوبة');
    }
    try {
      if (url.pathname.startsWith('/api/')) {
        const found = router.match(req.method, url.pathname);
        if (!found) throw new HttpError(404, 'المسار غير موجود');
        const user = auth.authorize(req, req.method, url.pathname);
        let result = await requestContext.run({ user }, () => found.handler({ req, res, params: found.params, query: url.searchParams }));
        // من لا يملك صلاحية رؤية الكلفة لا تصله في شاشات المواد والبيع وكشف الفواتير. شاشات المشتريات لها صلاحيتها.
        if (user && !user.permissions.includes('see_cost') && /^\/api\/(items|sales|documents|stocktake|alerts|offline)/.test(url.pathname)) result = hideCost(result);
        if (res.writableEnded) return; // المعالج أرسل الرد بنفسه (تنزيل ملف)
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
  return { server, db };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const port = Number(process.env.PORT) || 3000;
  const { server } = createApp();
  server.listen(port, '0.0.0.0', () => {
    console.log(`نظام الصيدلية يعمل على http://localhost:${port}`);
    if (!process.env.APP_PASSWORD) console.log('تنبيه: البرنامج بلا كلمة مرور. أضف APP_PASSWORD في Secrets قبل إدخال بيانات حقيقية.');
  });
}
