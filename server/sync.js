// المزامنة بين جهاز الصيدلية والخادم.
// جهاز الصيدلية هو المصدر الوحيد للبيانات: يعمل بقاعدة محلية ويرحّل تغييراتها إلى الخادم كل بضع دقائق.
// الخادم (APP_ROLE=mirror) نسخة للمتابعة: المشاهدة والتقارير، وما يُدخله المحاسب من قيود وسندات
// يُحفظ طلباً في صندوق الوارد ويُنفَّذ في الصيدلية عند أول مزامنة، ثم يعود ضمن النسخة. فلا تعارض ولا تكرار.
import { randomBytes, timingSafeEqual } from 'node:crypto';
import { getSetting, setSetting } from './db.js';
import { bad, HttpError, intParam } from './http.js';
import { currentUser } from './context.js';

// الجداول بترتيب الاعتماد: الأب قبل الابن. جلسات الدخول لا تُنقل.
export const SYNC_TABLES = ['settings', 'tax_rates', 'categories', 'shelves', 'scientific_names', 'suppliers', 'items', 'item_barcodes', 'item_alternatives', 'lots', 'users',
  'expense_categories', 'insurance_companies', 'insurance_classes', 'patients', 'insurance_claims', 'documents', 'document_lines', 'document_payments', 'cash_vouchers',
  'shift_closes', 'account_openings', 'cheques', 'accounts', 'journal_entries', 'journal_lines', 'einv_log', 'loyalty_moves', 'parties', 'audit_log'];
const PKS = { settings: ['key'], accounts: ['code'], item_alternatives: ['item_id', 'alt_item_id'] };
const pkOf = (t) => PKS[t] || ['id'];
// إعدادات لا تغادر جهازها: حالة المزامنة ومفتاحها، وصندوق الوارد، والمفتاح السري للفوترة.
const LOCAL_SETTING = (key) => /^(sync_|inbox:)/.test(key) || key === 'jofotara_secret' || key === 'ai_key';
const NAME = /^[a-z_][a-z0-9_]*$/;
const now = () => new Date().toISOString().slice(0, 19).replace('T', ' ');
// ما يُسمح للمحاسب بإدخاله من الخادم: سندات القبض والصرف وتصنيفاتها، القيود والحسابات، الأرصدة الافتتاحية، الشيكات.
// إعدادات يعدّلها المدير وحده من الويب: الفوترة والربط، الإعدادات العامة، وتعريف شركات التأمين. تُنفَّذ في الصيدلية كغيرها.
export const ADMIN_QUEUEABLE = /^\/api\/(settings|jofotara\/settings|insurance\/(sale-settings|companies)|loyalty\/settings)(\/|$)/;
// ما لا يُطلب من الويب أبداً: استيراد النسخ الكبيرة، إعداد المزامنة والحساب الأول، والدخول. الباقي يطلبه المدير وحده ويُنفَّذ في الصيدلية.
export const NEVER_QUEUED = /^\/api\/(import|sync|sync-client|mirror|setup|login|logout|offline|jofotara\/batch$)(\/|$)?/;
export const QUEUEABLE = /^\/api\/(cash\/(vouchers|categories)|accounting\/|accounts\/opening|cheques)(\/|$)/;
const tableExists = (db, t) => { try { db.prepare(`SELECT 1 FROM ${t} LIMIT 1`).all(); return true; } catch { return false; } };

export const isMirror = (env) => env.APP_ROLE === 'mirror';

function keyOk(req, env) {
  const want = Buffer.from(String(env.SYNC_KEY || ''));
  const given = Buffer.from(String(req.headers['x-sync-key'] || ''));
  return want.length >= 16 && given.length === want.length && timingSafeEqual(given, want);
}

async function readBody(req, limit = 12_000_000) {
  const chunks = [];
  let size = 0;
  for await (const c of req) {
    size += c.length;
    if (size > limit) throw new HttpError(413, 'حجم دفعة المزامنة أكبر من المسموح');
    chunks.push(c);
  }
  try { return JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}'); } catch { throw bad('دفعة المزامنة غير صالحة'); }
}

// ---------- جهة الخادم ----------
export function registerSync(router, db, env) {
  const mirror = isMirror(env);
  const needKey = (req) => {
    if (!mirror) throw new HttpError(404, 'هذا الجهاز ليس نسخة متابعة');
    if (!keyOk(req, env)) throw new HttpError(401, 'مفتاح المزامنة غير صحيح');
  };
  const inbox = () => db.prepare("SELECT key, value FROM settings WHERE key LIKE 'inbox:%' ORDER BY key").all()
    .map((r) => { try { return { id: r.key.slice(6), ...JSON.parse(r.value) }; } catch { return null; } }).filter(Boolean);

  function upsert(t, cols, rows) {
    if (!rows.length) return;
    const pk = pkOf(t);
    const rest = cols.filter((c) => !pk.includes(c));
    const tail = rest.length ? `DO UPDATE SET ${rest.map((c) => `${c} = excluded.${c}`).join(', ')}` : 'DO NOTHING';
    // دفعات صغيرة حتى لا يتجاوز عدد المعاملات حد قاعدة البيانات.
    const per = Math.max(1, Math.floor(900 / cols.length));
    for (let i = 0; i < rows.length; i += per) {
      const part = rows.slice(i, i + per);
      db.prepare(`INSERT INTO ${t} (${cols.join(', ')}) VALUES ${part.map(() => `(${cols.map(() => '?').join(', ')})`).join(', ')} ON CONFLICT (${pk.join(', ')}) ${tail}`).run(...part.flat());
    }
  }
  const remove = (t, pks) => {
    const pk = pkOf(t);
    const stmt = db.prepare(`DELETE FROM ${t} WHERE ${pk.map((c) => `${c} = ?`).join(' AND ')}`);
    for (const values of pks) stmt.run(...values);
  };

  router.post('/api/sync/push', async ({ req }) => {
    needKey(req);
    const body = await readBody(req);
    const errors = [];
    const guard = (label, fn) => { try { fn(); return true; } catch (err) { errors.push(`${label}: ${String(err.message).slice(0, 200)}`); return false; } };
    const valid = (x) => SYNC_TABLES.includes(x.t) && (!x.cols || x.cols.every((c) => NAME.test(c)));
    if (body.reset) {
      // إعادة بناء النسخة: تُفرَّغ الجداول من الابن إلى الأب ثم تُملأ من الصيدلية.
      guard('sessions', () => db.prepare('DELETE FROM sessions').run());
      for (const t of [...SYNC_TABLES].reverse()) {
        if (!tableExists(db, t)) continue;
        guard(t, () => (t === 'settings' ? db.prepare("DELETE FROM settings WHERE key NOT LIKE 'sync_%' AND key NOT LIKE 'inbox:%'").run() : db.prepare(`DELETE FROM ${t}`).run()));
      }
    }
    const deletes = (body.deletes || []).filter(valid).sort((a, b) => SYNC_TABLES.indexOf(b.t) - SYNC_TABLES.indexOf(a.t));
    // حذف يتعذر الآن لأن سطراً ما زال يشير إليه يُعاد بعد تحديث السطور.
    const retry = deletes.filter((d) => !guardQuiet(() => remove(d.t, d.pks)));
    for (const u of (body.upserts || []).filter(valid).sort((a, b) => SYNC_TABLES.indexOf(a.t) - SYNC_TABLES.indexOf(b.t))) {
      const rows = u.t === 'settings' ? u.rows.filter((r) => !LOCAL_SETTING(String(r[u.cols.indexOf('key')]))) : u.rows;
      guard(u.t, () => upsert(u.t, u.cols, rows));
    }
    for (const d of retry) guard(`delete ${d.t}`, () => remove(d.t, d.pks));
    if (body.done) {
      setSetting(db, 'sync_last_at', now());
      setSetting(db, 'sync_last_errors', errors.length ? errors.slice(0, 5).join(' | ') : '');
      if (db.dialect === 'postgres') {
        // السطور دخلت بأرقامها من الصيدلية، فيُضبط عدّاد كل جدول بعد آخر رقم.
        for (const t of SYNC_TABLES) if (pkOf(t)[0] === 'id' && pkOf(t).length === 1) guardQuiet(() => db.prepare(`SELECT setval(pg_get_serial_sequence('${t}', 'id'), COALESCE((SELECT MAX(id) FROM ${t}), 1))`).get());
      }
    }
    return { ok: !errors.length, errors };
  });
  function guardQuiet(fn) { try { fn(); return true; } catch { return false; } }

  router.get('/api/sync/inbox', ({ req }) => { needKey(req); return inbox().filter((x) => x.status !== 'failed'); });
  router.post('/api/sync/ack', async ({ req }) => {
    needKey(req);
    const b = await readBody(req, 100_000);
    const key = `inbox:${String(b.id || '')}`;
    const row = getSetting(db, key);
    if (!row) return { ok: true };
    if (b.ok) db.prepare('DELETE FROM settings WHERE key = ?').run(key);
    else {
      // طلب مدير فشل تنفيذه: يبقى للعرض بلا محتواه (قد يحمل مفتاحاً سرياً أو كلمة مرور).
      const item = JSON.parse(row);
      if (item.admin) item.body = {};
      setSetting(db, key, JSON.stringify({ ...item, status: 'failed', error: String(b.error || 'تعذر التنفيذ').slice(0, 300) }));
    }
    return { ok: true };
  });

  // للمتصفح على نسخة المتابعة: ما ينتظر التنفيذ في الصيدلية.
  router.get('/api/mirror/pending', () => {
    const me = currentUser();
    return inbox().filter((x) => !me || me.role === 'admin' || x.user_name === me.name).map(({ body, ...x }) => x);
  });
  router.delete('/api/mirror/pending/:id', ({ params }) => {
    db.prepare('DELETE FROM settings WHERE key = ?').run(`inbox:${String(params.id).replace(/[^0-9a-z-]/gi, '')}`);
    return { ok: true };
  });

  // يُستدعى من مسار الطلبات: على نسخة المتابعة يُحفظ إدخال المحاسب طلباً، وكل تعديل آخر يُرفض.
  async function mirrorWrite(req, path) {
    if (!mirror || req.method === 'GET') return null;
    if (/^\/api\/(sync|mirror|ai)\//.test(path) || ['/api/login', '/api/logout'].includes(path)) return null;
    const me = currentUser();
    const isAdmin = !me || me.role === 'admin';
    // المحاسب: القيود والسندات فقط. المدير: كل شيء عدا ما لا يُطلب من الويب، ويُنفَّذ في الصيدلية.
    if (!QUEUEABLE.test(path)) {
      if (!isAdmin) throw new HttpError(403, 'هذه نسخة المتابعة: للمشاهدة والتقارير وإدخال القيود والسندات. باقي العمليات من الويب للمدير فقط.');
      if (NEVER_QUEUED.test(path)) throw new HttpError(403, 'هذه العملية تتم من جهاز الصيدلية فقط (استيراد النسخ وإعداد المزامنة).');
    }
    const body = req.method === 'DELETE' ? {} : await readBody(req, 1_000_000);
    const id = `${Date.now()}-${randomBytes(4).toString('hex')}`;
    const user = currentUser();
    setSetting(db, `inbox:${id}`, JSON.stringify({ method: req.method, path, body, user_name: user?.name || null, admin: isAdmin && !QUEUEABLE.test(path), at: now(), status: 'pending' }));
    return { queued: true, id, message: '⏳ سُجّل الطلب. يُنفَّذ في الصيدلية عند المزامنة القادمة (خلال دقائق) ثم يظهر هنا.' };
  }
  return { mirrorWrite, info: () => ({ mirror, sync_last_at: mirror ? getSetting(db, 'sync_last_at', null) : null, pending: mirror ? inbox().length : 0 }) };
}

// ---------- جهة الصيدلية ----------
export function createSyncClient(db, { getPort, internalToken, fetchImpl = fetch, log = () => {} }) {
  const state = { running: false, last_ok_at: null, last_error: null, last_pushed: 0, last_applied: 0 };
  const config = () => ({ url: String(getSetting(db, 'sync_url', '') || '').replace(/\/+$/, ''), key: getSetting(db, 'sync_key', '') || '', minutes: Math.max(1, Number(getSetting(db, 'sync_minutes', '10')) || 10) });
  const tables = () => SYNC_TABLES.filter((t) => tableExists(db, t));

  // سجل التغييرات: محفّزات على القاعدة المحلية تسجّل كل إضافة وتعديل وحذف.
  function ensureTracking() {
    db.exec("CREATE TABLE IF NOT EXISTS sync_log (id INTEGER PRIMARY KEY, tbl TEXT NOT NULL, pk TEXT NOT NULL, op TEXT NOT NULL)");
    for (const t of tables()) {
      const arr = (row) => `json_array(${pkOf(t).map((c) => `${row}.${c}`).join(', ')})`;
      db.exec(`CREATE TRIGGER IF NOT EXISTS sync_ai_${t} AFTER INSERT ON ${t} BEGIN INSERT INTO sync_log (tbl, pk, op) VALUES ('${t}', ${arr('NEW')}, 'U'); END;
        CREATE TRIGGER IF NOT EXISTS sync_au_${t} AFTER UPDATE ON ${t} BEGIN INSERT INTO sync_log (tbl, pk, op) VALUES ('${t}', ${arr('NEW')}, 'U'); END;
        CREATE TRIGGER IF NOT EXISTS sync_ad_${t} AFTER DELETE ON ${t} BEGIN INSERT INTO sync_log (tbl, pk, op) VALUES ('${t}', ${arr('OLD')}, 'D'); END;`);
    }
  }
  const colsOf = (t) => db.prepare(`PRAGMA table_info(${t})`).all().map((c) => c.name);
  async function call(path, { method = 'GET', body } = {}) {
    const { url, key } = config();
    const res = await fetchImpl(url + path, { method, headers: { 'x-sync-key': key, ...(body ? { 'Content-Type': 'application/json' } : {}) }, body: body ? JSON.stringify(body) : undefined, signal: AbortSignal.timeout(120_000) });
    const data = await res.json().catch(() => null);
    if (!res.ok) throw new Error(data?.error || `الخادم أعاد ${res.status}`);
    return data;
  }

  // ما أدخله المحاسب على الخادم: يُنفَّذ هنا بالمسار العادي نفسه (تحقق، ترقيم، سجل تدقيق) ثم يُبلَّغ الخادم.
  async function pullInbox() {
    const items = await call('/api/sync/inbox');
    let applied = 0;
    for (const item of items) {
      let ok = false;
      let error = null;
      try {
        if (!QUEUEABLE.test(item.path) && !(item.admin && !NEVER_QUEUED.test(item.path))) throw new Error('نوع الطلب غير مسموح');
        const res = await fetch(`http://127.0.0.1:${getPort()}${item.path}`, { method: item.method, headers: { 'Content-Type': 'application/json', 'x-internal-token': internalToken, 'x-internal-user': encodeURIComponent(item.user_name || 'المحاسب') },
          body: item.method === 'DELETE' ? undefined : JSON.stringify(item.body || {}) });
        const data = await res.json().catch(() => null);
        ok = res.ok;
        if (!ok) error = data?.error || `رُفض الطلب (${res.status})`;
      } catch (err) { error = err.message; }
      await call('/api/sync/ack', { method: 'POST', body: { id: item.id, ok, error } });
      if (ok) applied++;
    }
    return applied;
  }

  const CHUNK = 1500;
  async function pushFull(upTo) {
    let first = true;
    let sent = 0;
    for (const t of tables()) {
      const cols = colsOf(t);
      const pk = pkOf(t);
      let offset = 0;
      for (;;) {
        const batch = db.prepare(`SELECT * FROM ${t} ORDER BY ${pk.join(', ')} LIMIT ${CHUNK} OFFSET ${offset}`).all();
        // الإعدادات المحلية (المفاتيح وحالة المزامنة) لا تغادر الجهاز.
        const rows = batch.filter((r) => t !== 'settings' || !LOCAL_SETTING(String(r.key))).map((r) => cols.map((c) => r[c]));
        if (!batch.length && offset) break;
        const r = await call('/api/sync/push', { method: 'POST', body: { reset: first, upserts: rows.length ? [{ t, cols, rows }] : [] } });
        if (r.errors?.length) log(`مزامنة ${t}: ${r.errors[0]}`);
        first = false;
        sent += rows.length;
        offset += batch.length;
        if (batch.length < CHUNK) break;
      }
    }
    const done = await call('/api/sync/push', { method: 'POST', body: { done: true } });
    db.prepare('DELETE FROM sync_log WHERE id <= ?').run(upTo);
    setSetting(db, 'sync_seeded', '1');
    return { sent, errors: done.errors || [] };
  }
  async function pushChanges(upTo) {
    const changed = db.prepare('SELECT tbl, pk FROM sync_log WHERE id <= ? GROUP BY tbl, pk').all(upTo);
    const upserts = [];
    const deletes = [];
    let sent = 0;
    for (const t of tables()) {
      const mine = changed.filter((c) => c.tbl === t);
      if (!mine.length) continue;
      const cols = colsOf(t);
      const pk = pkOf(t);
      const find = db.prepare(`SELECT * FROM ${t} WHERE ${pk.map((c) => `${c} = ?`).join(' AND ')}`);
      const rows = [];
      const gone = [];
      for (const c of mine) {
        const values = JSON.parse(c.pk);
        if (t === 'settings' && LOCAL_SETTING(String(values[0]))) continue;
        const row = find.get(...values);
        if (row) rows.push(cols.map((k) => row[k])); else gone.push(values);
      }
      if (rows.length) upserts.push({ t, cols, rows });
      if (gone.length) deletes.push({ t, pks: gone });
      sent += rows.length + gone.length;
    }
    // دفعات بترتيب الجداول. الحذف يُرسل مع الأولى ويُعاد مع الأخيرة لما تعذّر حذفه قبل تحديث ما يشير إليه.
    const parts = [];
    for (const u of upserts) for (let i = 0; i < u.rows.length; i += CHUNK) parts.push({ t: u.t, cols: u.cols, rows: u.rows.slice(i, i + CHUNK) });
    if (!parts.length) parts.push(null);
    let errors = [];
    for (let i = 0; i < parts.length; i++) {
      const last = i === parts.length - 1;
      const r = await call('/api/sync/push', { method: 'POST', body: { deletes: i === 0 || last ? deletes : [], upserts: parts[i] ? [parts[i]] : [], done: last } });
      if (last) errors = r.errors || [];
    }
    db.prepare('DELETE FROM sync_log WHERE id <= ?').run(upTo);
    return { sent, errors };
  }

  async function run({ full = false } = {}) {
    const { url, key } = config();
    if (!url || !key) throw bad('أدخل رابط الخادم ومفتاح المزامنة أولاً');
    if (state.running) return { busy: true };
    state.running = true;
    try {
      ensureTracking();
      state.last_applied = await pullInbox();
      const upTo = db.prepare('SELECT COALESCE(MAX(id), 0) AS n FROM sync_log').get().n;
      const pending = db.prepare('SELECT COUNT(*) AS n FROM sync_log').get().n;
      // أول مرة، أو بعد تغيير شامل (مثل إعادة الاستيراد من Smart): تُبنى نسخة الخادم من جديد.
      const r = full || getSetting(db, 'sync_seeded', '') !== '1' || pending > 40000 ? await pushFull(upTo) : await pushChanges(upTo);
      state.last_pushed = r.sent;
      state.last_ok_at = now();
      state.last_error = r.errors.length ? `وصلت البيانات مع ملاحظات: ${r.errors[0]}` : null;
      setSetting(db, 'sync_last_ok_at', state.last_ok_at);
      return { ok: true, pushed: r.sent, applied: state.last_applied, errors: r.errors };
    } catch (err) {
      state.last_error = err.cause?.code === 'ENOTFOUND' || /fetch failed|timeout/i.test(err.message) ? 'تعذر الوصول إلى الخادم. تُعاد المحاولة تلقائياً.' : err.message;
      throw new HttpError(502, state.last_error);
    } finally {
      state.running = false;
    }
  }

  let timer = null;
  function start() {
    try { if (config().url) ensureTracking(); } catch { /* تُنشأ عند أول مزامنة */ }
    const tick = async () => {
      const { url, key, minutes } = config();
      if (url && key) { try { const r = await run(); if (r.ok) log(`مزامنة: رُحّل ${r.pushed} سطراً ونُفّذ ${r.applied} طلباً من الخادم.`); } catch (err) { log(`مزامنة: ${err.message}`); } }
      timer = setTimeout(tick, minutes * 60_000);
      timer.unref?.();
    };
    timer = setTimeout(tick, 15_000);
    timer.unref?.();
  }
  const status = () => {
    const c = config();
    let waiting = 0;
    try { waiting = db.prepare('SELECT COUNT(*) AS n FROM sync_log').get().n; } catch { /* لم تبدأ المزامنة بعد */ }
    return { configured: !!(c.url && c.key), url: c.url, has_key: !!c.key, minutes: c.minutes, seeded: getSetting(db, 'sync_seeded', '') === '1', waiting,
      last_ok_at: state.last_ok_at || getSetting(db, 'sync_last_ok_at', null), last_error: state.last_error, running: state.running };
  };
  // بعد أي تعديل (بيع، شراء، تعديل تاريخ): مزامنة قريبة حتى تظهر على نسخة المتابعة خلال أقل من دقيقة بدل انتظار الدورة.
  let soon = null;
  let started = false;
  const startAll = () => { started = true; start(); };
  function nudge() {
    if (!started || soon) return;
    soon = setTimeout(async () => {
      soon = null;
      const { url, key } = config();
      if (!url || !key || state.running) return;
      try { await run(); } catch (err) { log(`مزامنة: ${err.message}`); }
    }, 20_000);
    soon.unref?.();
  }
  return { run, start: startAll, status, ensureTracking, nudge, stop: () => { clearTimeout(timer); clearTimeout(soon); started = false; } };
}

// مسارات إعداد المزامنة على جهاز الصيدلية (للمدير).
export function registerSyncClient(router, db, client) {
  router.get('/api/sync-client', () => client.status());
  router.put('/api/sync-client', async ({ req }) => {
    const b = await readBody(req, 100_000);
    const url = String(b.url ?? '').trim().replace(/\/+$/, '');
    if (url && !/^https?:\/\/[^\s/]+/.test(url)) throw bad('رابط الخادم يبدأ بـ https://', 'url');
    setSetting(db, 'sync_url', url);
    if (b.key) {
      if (String(b.key).length < 16) throw bad('مفتاح المزامنة 16 خانة على الأقل، وهو نفسه SYNC_KEY على الخادم', 'key');
      setSetting(db, 'sync_key', String(b.key));
    }
    setSetting(db, 'sync_minutes', String(Math.min(1440, Math.max(1, Math.round(Number(b.minutes) || 10)))));
    if (url) client.ensureTracking();
    return client.status();
  });
  router.post('/api/sync-client/run', async ({ req }) => client.run({ full: (await readBody(req, 1000)).full === true }));
}
