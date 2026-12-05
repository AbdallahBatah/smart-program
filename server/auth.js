// المستخدمون والدخول والصلاحيات.
// ما دام لا يوجد أي مستخدم فالبرنامج مفتوح (وضع الإعداد). بعد إنشاء أول مدير يصبح الدخول إلزامياً لكل شيء.
import { readFileSync } from 'node:fs';
import { createHash, randomBytes, scryptSync, timingSafeEqual } from 'node:crypto';
import { audit, getSetting } from './db.js';
import { bad, HttpError, intParam, notFound, readJson } from './http.js';
import { currentUser } from './context.js';

export const PERMISSIONS = {
  sales: 'البيع', purchases: 'المشتريات وسندات الإدخال', returns: 'المرتجعات وسندات الإخراج والإتلاف', sales_delete: 'حذف فاتورة مبيعات', price_edit: 'تعديل سعر المادة في فاتورة البيع', docs_delete: 'حذف المستندات',
  see_cost: 'رؤية الكلفة والربح في المواد والفواتير', items_edit: 'تعديل المواد والأسعار', stocktake: 'الجرد', cash: 'الصندوق وإغلاق الوردية', reports: 'التقارير ولوحة المؤشرات (تُظهر الكلفة والربح)',
  insurance: 'التأمين والمطالبات وتعريف المرضى', accounting: 'المحاسبة (القيود والقوائم المالية)', ai: 'المساعد الذكي', all_shifts: 'رؤية مبيعات كل الورديات (بدونها يرى ورديته فقط)', definitions: 'التعريفات والإعدادات ونقل البيانات', users: 'إدارة المستخدمين',
};
export const ROLES = {
  admin: { label: 'مدير', permissions: Object.keys(PERMISSIONS) },
  pharmacist: { label: 'صيدلاني', permissions: ['sales', 'sales_delete', 'price_edit', 'purchases', 'returns', 'see_cost', 'items_edit', 'stocktake', 'cash', 'insurance', 'ai'] },
  cashier: { label: 'كاشير', permissions: ['sales', 'cash'] },
};

const hash = (password, salt) => scryptSync(password, salt, 32).toString('hex');
const SESSION_DAYS = 14;
// رمز الجلسة يُحفظ في القاعدة مُجزَّأً، فمن يطّلع على القاعدة أو نسخة منها لا يستطيع الدخول به.
const tokenHash = (token) => createHash('sha256').update(token).digest('hex');

// أي صلاحية يحتاجها الطلب. null = يكفي أن يكون داخلاً.
export function requiredPermission(method, path) {
  const write = method !== 'GET';
  if (path.startsWith('/api/users')) return 'users';
  if (path.startsWith('/api/backup')) return 'definitions';
  if (path.startsWith('/api/import') || path.startsWith('/api/settings') || path.startsWith('/api/taxes')) return write ? 'definitions' : null;
  if (/^\/api\/(categories|shelves|scientific-names|suppliers)/.test(path)) return write ? 'definitions' : null;
  if (path.startsWith('/api/stocktake')) return 'stocktake';
  if (path.startsWith('/api/items') || path.startsWith('/api/lots')) return write ? 'items_edit' : null;
  if (path.startsWith('/api/sales')) return write ? 'sales' : null;
  if (path.startsWith('/api/purchases')) return 'purchases';
  if (path.startsWith('/api/sale-returns') || path.startsWith('/api/stock-vouchers')) return 'returns';
  // الحذف يُفحص داخل المسار: فاتورة المبيعات بصلاحية «حذف فاتورة مبيعات» أو «حذف المستندات»، وغيرها بالثانية فقط.
  if (path.startsWith('/api/documents')) return null;
  if (path.startsWith('/api/cash') || path.startsWith('/api/accounts') || path.startsWith('/api/cheques')) return 'cash';
  if (path.startsWith('/api/insurance') || path.startsWith('/api/patients') || path.startsWith('/api/loyalty')) return write ? 'insurance' : null;
  if (path.startsWith('/api/retail-items')) return write ? 'items_edit' : null;
  if (path.startsWith('/api/jofotara/settings')) return write ? 'definitions' : null;
  if (path.startsWith('/api/jofotara')) return 'sales';
  if (path.startsWith('/api/accounting')) return 'accounting';
  if (path.startsWith('/api/sync-client')) return 'users';
  if (path.startsWith('/api/parties')) return write ? 'definitions' : null;
  // لوحة المساعد الذكي لمن يملك صلاحية المساعد؛ الأرباح والكلف ومبيعات الورديات الأخرى تُحجب داخلها حسب الصلاحية.
  if (path.startsWith('/api/dashboard')) return 'ai';
  if (path.startsWith('/api/reports')) return 'reports';
  if (path.startsWith('/api/ai/settings')) return 'users';
  if (path.startsWith('/api/ai')) return 'ai';
  return null;
}

const PUBLIC = ['/api/me', '/api/login', '/api/logout', '/api/setup', '/api/offline/files'];
const cookieOf = (req) => (String(req.headers.cookie || '').match(/(?:^|;\s*)sid=([a-f0-9]{64})/) || [])[1] || null;

// رقم الإصدار من package.json، وتاريخ البناء من version.json الذي يضعه ملف التثبيت إن وُجد.
export const APP_VERSION = (() => {
  const read = (f) => { try { return JSON.parse(readFileSync(new URL(`../${f}`, import.meta.url), 'utf8')); } catch { return {}; } };
  const built = read('version.json').built;
  return `${read('package.json').version || ''}${built ? ` (${built})` : ''}`;
})();

export function createAuth(db, env = process.env, { internalToken = null } = {}) {
  let extraInfo = () => ({});
  // على Replit أو في الإنتاج لا يعمل شيء قبل إنشاء حساب المدير. محلياً (للتجربة والاختبارات) يبقى وضع الإعداد مفتوحاً.
  const setupLocked = env.OPEN_SETUP !== '1' && !!(env.REPL_ID || env.REPLIT_DEPLOYMENT || env.NODE_ENV === 'production' || env.REQUIRE_SETUP === '1');
  const setupCode = String(env.SETUP_CODE || '');
  const hasUsers = () => db.prepare('SELECT COUNT(*) AS n FROM users').get().n > 0;
  const publicUser = (u) => u && { id: u.id, username: u.username, name: u.name, role: u.role, role_label: ROLES[u.role]?.label || u.role, is_active: !!u.is_active,
    max_discount_pct: u.role === 'admin' ? 100 : u.max_discount_pct, edit_days: u.role === 'admin' ? 36500 : u.edit_days,
    permissions: u.role === 'admin' ? Object.keys(PERMISSIONS) : JSON.parse(u.permissions_json || '[]') };

  function userOf(req) {
    const token = cookieOf(req);
    if (!token) return null;
    const row = db.prepare("SELECT u.* FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.token = ? AND s.expires_at > datetime('now') AND u.is_active = 1").get(tokenHash(token));
    return publicUser(row);
  }

  // يتحقق من الدخول والصلاحية. يعيد المستخدم، أو null في وضع الإعداد.
  function authorize(req, method, path) {
    // مسارات المزامنة يحميها مفتاحها لا جلسة الدخول.
    if (path.startsWith('/api/sync/')) return null;
    // طلب داخلي من عميل المزامنة على هذا الجهاز نفسه: ينفَّذ باسم المحاسب الذي أدخله على الخادم.
    if (internalToken && req.headers['x-internal-token'] === internalToken && ['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(req.socket.remoteAddress)) {
      let name = 'المحاسب';
      try { name = decodeURIComponent(String(req.headers['x-internal-user'] || '')) || name; } catch { /* الاسم الافتراضي */ }
      return { id: 0, username: 'sync', name: `${name} (من الخادم)`, role: 'admin', permissions: Object.keys(PERMISSIONS) };
    }
    if (!hasUsers()) {
      if (setupLocked && !PUBLIC.includes(path)) throw new HttpError(401, 'أنشئ حساب المدير أولاً');
      return null;
    }
    const user = userOf(req);
    if (PUBLIC.includes(path)) return user;
    if (!user) throw new HttpError(401, 'سجّل الدخول أولاً');
    const need = requiredPermission(method, path);
    if (need && !user.permissions.includes(need)) throw new HttpError(403, `لا تملك صلاحية «${PERMISSIONS[need]}». راجع المدير.`);
    // التقارير ولوحة المؤشرات والمحاسبة تعرض مبيعات كل الفترات، فتحتاج صلاحية «كل الورديات» أيضاً.
    if (/^\/api\/(reports|accounting)/.test(path) && user.role !== 'admin' && !user.permissions.includes('all_shifts')) {
      throw new HttpError(403, `هذه الشاشة تعرض مبيعات كل الورديات وتحتاج صلاحية «${PERMISSIONS.all_shifts}». راجع المدير.`);
    }
    return user;
  }

  // قفل مؤقت بعد محاولات خاطئة متكررة.
  const fails = new Map();
  function startSession(res, req, userId) {
    const token = randomBytes(32).toString('hex');
    db.prepare("DELETE FROM sessions WHERE expires_at <= datetime('now')").run();
    db.prepare(`INSERT INTO sessions (token, user_id, expires_at) VALUES (?, ?, datetime('now', '+${SESSION_DAYS} days'))`).run(tokenHash(token), userId);
    const secure = req.headers['x-forwarded-proto'] === 'https' ? '; Secure' : '';
    res.setHeader('Set-Cookie', `sid=${token}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${SESSION_DAYS * 86400}${secure}`);
  }
  function cleanUser(body, { requirePassword }) {
    const username = String(body.username ?? '').trim().toLowerCase();
    const name = String(body.name ?? '').trim();
    const password = String(body.password ?? '');
    if (password.length > 200) throw bad('كلمة المرور طويلة جداً', 'password');
    if (!/^[a-z0-9_.-]{3,30}$/.test(username)) throw bad('اسم الدخول 3 أحرف على الأقل، بالإنجليزية والأرقام فقط', 'username');
    if (!name) throw bad('اكتب اسم المستخدم الظاهر', 'name');
    if ((requirePassword || password) && password.length < 6) throw bad('كلمة المرور 6 خانات على الأقل', 'password');
    const role = ROLES[body.role] ? body.role : 'pharmacist';
    const permissions = Array.isArray(body.permissions) ? body.permissions.filter((p) => PERMISSIONS[p]) : ROLES[role].permissions;
    const maxDiscount = body.max_discount_pct === undefined || body.max_discount_pct === '' ? 100 : Number(body.max_discount_pct);
    const editDays = body.edit_days === undefined || body.edit_days === '' ? 0 : Math.round(Number(body.edit_days));
    if (!(maxDiscount >= 0 && maxDiscount <= 100)) throw bad('أقصى خصم بين 0 و100', 'max_discount_pct');
    if (!(editDays >= 0 && editDays <= 3650)) throw bad('أيام التعديل رقم صحيح من 0 فأكثر', 'edit_days');
    return { username, name, password, role, maxDiscount, editDays, permissions: role === 'admin' ? Object.keys(PERMISSIONS) : permissions };
  }

  function register(router) {
    router.get('/api/me', ({ req }) => ({ ...extraInfo(), has_users: hasUsers(), user: userOf(req), setup_required: setupLocked && !hasUsers(), setup_code_required: !!setupCode && !hasUsers(),
      // ملفات النشر على Replit تُمسح مع كل نشر جديد، فقاعدة بيانات على القرص هناك غير آمنة.
      ephemeral_storage: !!env.REPLIT_DEPLOYMENT && db.dialect !== 'postgres',
      database_storage: db.dialect === 'postgres' ? 'postgres' : 'sqlite',
      version: APP_VERSION,
      brand: { name: getSetting(db, 'pharmacy_name', ''), logo: getSetting(db, 'pharmacy_logo', '') }, permissions: PERMISSIONS, roles: Object.fromEntries(Object.entries(ROLES).map(([k, r]) => [k, r])) }));

    // إنشاء أول مدير. يعمل مرة واحدة فقط، ما دام لا يوجد مستخدمون.
    router.post('/api/setup', async ({ req, res }) => {
      if (hasUsers()) throw new HttpError(403, 'أُنشئ حساب المدير من قبل');
      const body = await readJson(req);
      if (setupCode) {
        const given = Buffer.from(String(body.setup_code ?? ''));
        const want = Buffer.from(setupCode);
        if (given.length !== want.length || !timingSafeEqual(given, want)) throw new HttpError(403, 'رمز الإعداد غير صحيح');
      }
      const u = cleanUser({ ...body, role: 'admin' }, { requirePassword: true });
      const salt = randomBytes(16).toString('hex');
      const id = Number(db.prepare("INSERT INTO users (username, name, pass_hash, salt, role, permissions_json) VALUES (?, ?, ?, ?, 'admin', '[]')").run(u.username, u.name, hash(u.password, salt), salt).lastInsertRowid);
      startSession(res, req, id);
      audit(db, { user: u.name, entity: 'users', entityId: id, action: 'setup' });
      return { ok: true };
    });

    router.post('/api/login', async ({ req, res }) => {
      const body = await readJson(req);
      const username = String(body.username ?? '').trim().toLowerCase().slice(0, 60);
      if (fails.size > 5000) fails.clear();
      const ip = 'ip:' + String(req.headers['x-forwarded-for'] || req.socket.remoteAddress || '').split(',')[0].trim();
      const fi = fails.get(ip);
      if (fi && fi.count >= 30 && Date.now() - fi.at < 5 * 60_000) throw new HttpError(429, 'محاولات كثيرة خاطئة. انتظر 5 دقائق ثم حاول.');
      const f = fails.get(username);
      if (f && f.count >= 5 && Date.now() - f.at < 5 * 60_000) throw new HttpError(429, 'محاولات كثيرة خاطئة. انتظر 5 دقائق ثم حاول.');
      const u = db.prepare('SELECT * FROM users WHERE lower(username) = ? AND is_active = 1').get(username);
      const given = Buffer.from(hash(String(body.password ?? ''), u?.salt || 'x'), 'hex');
      const ok = !!u && timingSafeEqual(given, Buffer.from(u.pass_hash, 'hex'));
      if (!ok) {
        fails.set(username, { count: f && Date.now() - f.at < 5 * 60_000 ? f.count + 1 : 1, at: Date.now() });
        fails.set(ip, { count: fi && Date.now() - fi.at < 5 * 60_000 ? fi.count + 1 : 1, at: Date.now() });
        throw new HttpError(401, 'اسم الدخول أو كلمة المرور غير صحيحة');
      }
      fails.delete(username);
      startSession(res, req, u.id);
      return { user: publicUser(u) };
    });

    router.post('/api/logout', ({ req, res }) => {
      const token = cookieOf(req);
      if (token) db.prepare('DELETE FROM sessions WHERE token = ?').run(tokenHash(token));
      res.setHeader('Set-Cookie', 'sid=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0');
      return { ok: true };
    });

    router.get('/api/users', () => db.prepare('SELECT * FROM users ORDER BY is_active DESC, name').all().map(publicUser));

    router.post('/api/users', async ({ req }) => {
      const u = cleanUser(await readJson(req), { requirePassword: true });
      if (db.prepare('SELECT 1 FROM users WHERE lower(username) = ?').get(u.username)) throw bad('اسم الدخول مستخدم', 'username');
      const salt = randomBytes(16).toString('hex');
      const id = Number(db.prepare('INSERT INTO users (username, name, pass_hash, salt, role, permissions_json, max_discount_pct, edit_days) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
        .run(u.username, u.name, hash(u.password, salt), salt, u.role, JSON.stringify(u.permissions), u.maxDiscount, u.editDays).lastInsertRowid);
      audit(db, { entity: 'users', entityId: id, action: 'create', after: { username: u.username, role: u.role } });
      return publicUser(db.prepare('SELECT * FROM users WHERE id = ?').get(id));
    });

    router.put('/api/users/:id', async ({ req, params }) => {
      const id = intParam(params.id);
      const old = db.prepare('SELECT * FROM users WHERE id = ?').get(id);
      if (!old) throw notFound('المستخدم غير موجود');
      const body = await readJson(req);
      const u = cleanUser({ ...body, username: old.username.toLowerCase() }, { requirePassword: false });
      const active = body.is_active === undefined ? old.is_active : body.is_active ? 1 : 0;
      // لا يبقى البرنامج بلا مدير فعّال.
      const otherAdmins = db.prepare("SELECT COUNT(*) AS n FROM users WHERE role = 'admin' AND is_active = 1 AND id <> ?").get(id).n;
      if (old.role === 'admin' && (u.role !== 'admin' || !active) && !otherAdmins) throw bad('لا يمكن إيقاف آخر مدير أو تغيير دوره.');
      db.prepare('UPDATE users SET name = ?, role = ?, permissions_json = ?, is_active = ?, max_discount_pct = ?, edit_days = ? WHERE id = ?').run(u.name, u.role, JSON.stringify(u.permissions), active, u.maxDiscount, u.editDays, id);
      if (u.password) {
        const salt = randomBytes(16).toString('hex');
        db.prepare('UPDATE users SET pass_hash = ?, salt = ? WHERE id = ?').run(hash(u.password, salt), salt, id);
        db.prepare('DELETE FROM sessions WHERE user_id = ? AND token <> ?').run(id, tokenHash(cookieOf(req) || ''));
      }
      if (!active) db.prepare('DELETE FROM sessions WHERE user_id = ?').run(id);
      audit(db, { entity: 'users', entityId: id, action: 'update', after: { role: u.role, is_active: active, password_changed: !!u.password } });
      return publicUser(db.prepare('SELECT * FROM users WHERE id = ?').get(id));
    });
  }

  return { authorize, register, hasUsers, setInfo: (fn) => { extraInfo = fn; } };
}

export { currentUser };
