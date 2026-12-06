// لوحة المؤشرات والمساعد الذكي.
// المؤشرات والتنبيهات تُحسب من قاعدة البيانات مباشرة (بلا ذكاء اصطناعي، فهي دقيقة ومجانية).
// الذكاء الاصطناعي يُستخدم للشرح والإرشاد: تعارض الأدوية، معلومات المادة، الأسئلة، وقراءة فاتورة المورد.
// لا يُرسل إلى النموذج اسم مريض ولا بيانات شخصية: أسماء المواد والأرقام فقط.
import { bad, readJson } from '../http.js';
import { getSetting, setSetting } from '../db.js';
import { canSeeCost } from '../context.js';
import { seesAllShifts, businessDay } from '../shift.js';
import { DOC_TAX } from './reports.js';
import { LINE_NET, LINE_GROSS } from './insights.js';
import { aiConfig, aiEnabled, callGemini, jsonOf, runWithTools } from '../ai.js';

const iso = (d) => d.toISOString().slice(0, 10);
const daysFromNow = (n) => iso(new Date(Date.now() + n * 86400000));
const PER_BOX = '(MAX(1, i.strips_per_box) * MAX(1, i.pills_per_strip))';
const jod = (fils) => Math.round(fils) / 1000;

const SAFETY = 'أنت مساعد داخل برنامج صيدلية في الأردن وتخاطب صيدلانياً مرخّصاً. اكتب بالعربية الواضحة وأبقِ أسماء الأدوية والمواد الفعالة بالإنجليزية. كن موجزاً وعملياً. ما تقدمه معلومات مساندة والقرار للصيدلاني. إن لم تكن متأكداً من معلومة فقل ذلك صراحة ولا تخمّن.';

export function registerAi(router, db, baseOpts = {}) {
  // المفتاح والنموذج: من متغيرات التشغيل (Secrets على الخادم) أولاً، وإلا مما حُفظ في إعدادات هذا الجهاز.
  const baseEnv = baseOpts.env || process.env;
  const opts = { ...baseOpts, env: new Proxy(baseEnv, { get(target, prop) {
    if (target[prop]) return target[prop];
    if (prop === 'GEMINI_API_KEY') return getSetting(db, 'ai_key', '') || undefined;
    if (prop === 'GEMINI_MODEL') return getSetting(db, 'ai_model', '') || undefined;
    return target[prop];
  } }) };
  router.get('/api/ai/settings', () => ({ has_key: aiEnabled(opts.env), from_secrets: !!baseEnv.GEMINI_API_KEY, model: aiConfig(opts.env).model }));
  router.put('/api/ai/settings', async ({ req }) => {
    const b = await readJson(req);
    const key = String(b.key ?? '').trim();
    if (key && key.length < 20) throw bad('مفتاح Gemini غير مكتمل', 'key');
    if (key) setSetting(db, 'ai_key', key);
    if (b.clear_key) setSetting(db, 'ai_key', '');
    const model = String(b.model ?? '').trim();
    if (model && !/^[a-z0-9.\-_]{3,60}$/i.test(model)) throw bad('اسم النموذج غير صحيح', 'model');
    setSetting(db, 'ai_model', model);
    return { has_key: aiEnabled(opts.env), from_secrets: !!baseEnv.GEMINI_API_KEY, model: aiConfig(opts.env).model };
  });
  const all = (sql, ...a) => db.prepare(sql).all(...a);
  const one = (sql, ...a) => db.prepare(sql).get(...a);

  // ---------- بيانات مشتركة ----------
  // ملخص المبيعات لفترة بالتاريخ، أو ليوم العمل الحالي (من 7 صباحاً) بوقت إنشاء الفاتورة حتى يطابق شريط البيع لحظة بلحظة.
  const salesSummary = (from, to, day = null) => {
    const when = day ? 'd.legacy = 0 AND d.created_at >= ? AND d.created_at < ?' : 'd.doc_date BETWEEN ? AND ?';
    const args = day ? [day.from, day.to] : [from, to];
    const r = one(
      `SELECT COUNT(*) AS invoices, COALESCE(SUM(d.total_fils), 0) AS total, COALESCE(SUM(${DOC_TAX}), 0) AS tax, COALESCE(SUM(d.cost_fils), 0) AS cost
       FROM documents d WHERE d.type = 'sale' AND d.status = 'posted' AND ${when}`, ...args);
    const ret = one(`SELECT COALESCE(SUM(d.total_fils), 0) AS total FROM documents d WHERE d.type = 'sale_return' AND d.status = 'posted' AND ${when}`, ...args);
    // الربح بطريقة كشف الأرباح: صافي السطور قبل الضريبة وبعد خصم الفاتورة ناقص كلفتها. ومع الضريبة: قيمتها شاملة الضريبة ناقص كلفتها.
    const sums = one(`SELECT COALESCE(SUM(${LINE_NET}), 0) AS n, COALESCE(SUM(${LINE_GROSS}), 0) AS g FROM document_lines l JOIN documents d ON d.id = l.document_id
       WHERE d.type = 'sale' AND d.status = 'posted' AND ${when}`, ...args);
    // كل طرق الدفع: نقدي، بطاقة، كليك، ذمم، تأمين، محفظة.
    const methods = all(`SELECT p.method AS method, COALESCE(SUM(p.amount_fils), 0) AS amount_fils FROM document_payments p JOIN documents d ON d.id = p.document_id
       WHERE d.type = 'sale' AND d.status = 'posted' AND ${when} GROUP BY p.method ORDER BY 2 DESC`, ...args);
    return { from, to, invoices: r.invoices, total_fils: r.total, tax_fils: r.tax, cost_fils: r.cost, returns_fils: ret.total, net_fils: sums.n,
      profit_fils: sums.n - r.cost, profit_with_tax_fils: sums.g - r.cost, methods };
  };

  const topItems = (from, to, limit = 10) =>
    all(
      `SELECT i.id, i.name, SUM(l.qty_base) * 1.0 / ${PER_BOX} AS boxes, SUM(l.total_fils) AS total_fils
       FROM document_lines l JOIN documents d ON d.id = l.document_id JOIN items i ON i.id = l.item_id
       WHERE d.type = 'sale' AND d.status = 'posted' AND d.doc_date BETWEEN ? AND ?
       GROUP BY i.id ORDER BY total_fils DESC LIMIT ?`, from, to, limit);

  // تشغيلات قريبة الانتهاء مرتبة بالأقرب: «بِعها أولاً».
  const nearExpiry = (days = 90, limit = 30) =>
    all(
      `SELECT i.id AS item_id, i.name, l.expiry, l.qty_base * 1.0 / ${PER_BOX} AS boxes, l.sale_fils,
              CAST(ROUND(l.qty_base * 1.0 / ${PER_BOX} * l.cost_fils) AS INTEGER) AS cost_value_fils,
              CAST(julianday(l.expiry) - julianday(?) AS INTEGER) AS days_left
       FROM lots l JOIN items i ON i.id = l.item_id
       WHERE l.qty_base > 0 AND l.expiry IS NOT NULL AND l.expiry >= ? AND l.expiry <= ?
       ORDER BY l.expiry, cost_value_fils DESC LIMIT ?`, iso(new Date()), iso(new Date()), daysFromNow(days), limit);

  const expiredStock = (limit = 30) =>
    all(
      `SELECT i.id AS item_id, i.name, l.expiry, l.qty_base * 1.0 / ${PER_BOX} AS boxes,
              CAST(ROUND(l.qty_base * 1.0 / ${PER_BOX} * l.cost_fils) AS INTEGER) AS cost_value_fils
       FROM lots l JOIN items i ON i.id = l.item_id
       WHERE l.qty_base > 0 AND l.expiry IS NOT NULL AND l.expiry < ? ORDER BY cost_value_fils DESC LIMIT ?`, iso(new Date()), limit);

  // نواقص: مواد بيعت في آخر 60 يوماً ورصيدها الآن صفر، مرتبة بالأكثر بيعاً.
  const shortages = (limit = 20) =>
    all(
      `SELECT i.id AS item_id, i.name, SUM(l.qty_base) * 1.0 / ${PER_BOX} AS sold_boxes
       FROM document_lines l JOIN documents d ON d.id = l.document_id JOIN items i ON i.id = l.item_id
       WHERE d.type = 'sale' AND d.status = 'posted' AND d.doc_date >= ? AND i.is_active = 1
         AND COALESCE((SELECT SUM(qty_base) FROM lots WHERE item_id = i.id), 0) <= 0
       GROUP BY i.id ORDER BY sold_boxes DESC LIMIT ?`, daysFromNow(-60), limit);

  const stockSearch = (q, limit = 15) =>
    all(
      `SELECT i.id, i.name, s.name AS scientific, i.sale_fils,
              COALESCE((SELECT SUM(qty_base) FROM lots WHERE item_id = i.id), 0) * 1.0 / ${PER_BOX} AS boxes
       FROM items i LEFT JOIN scientific_names s ON s.id = i.scientific_id
       WHERE i.is_active = 1 AND (i.name LIKE ? OR s.name LIKE ?) ORDER BY boxes DESC LIMIT ?`, `%${q}%`, `%${q}%`, limit);

  const itemsForAi = (ids) => {
    const list = [...new Set((ids || []).map(Number).filter(Boolean))].slice(0, 20);
    return list
      .map((id) => one('SELECT i.id, i.name, s.name AS scientific FROM items i LEFT JOIN scientific_names s ON s.id = i.scientific_id WHERE i.id = ?', id))
      .filter(Boolean);
  };
  const describe = (items) => items.map((i, n) => `${n + 1}. ${i.name}${i.scientific ? ` (المادة الفعالة: ${i.scientific})` : ''}`).join('\n');

  // ---------- لوحة المؤشرات (بلا ذكاء اصطناعي) ----------
  router.get('/api/dashboard', ({ query }) => {
    // «اليوم» هو يوم العمل بتوقيت الصيدلية (يبدأ 7 صباحاً)، لا تاريخ الخادم.
    const day = businessDay(db);
    const now = day.date > iso(new Date()) ? day.date : iso(new Date());
    const monthStart = `${now.slice(0, 7)}-01`;
    const isDay = (v) => /^\d{4}-\d{2}-\d{2}$/.test(v || '');
    // فترة اختيارية للمؤشرات والرسم والأكثر مبيعاً. بدونها: آخر 14 يوماً للرسم وآخر 30 يوماً للأكثر مبيعاً.
    const custom = isDay(query?.get('from')) && isDay(query?.get('to'));
    const from = custom ? query.get('from') : daysFromNow(-13);
    const to = custom ? query.get('to') : now;
    const topLimit = Math.min(2000, Math.max(1, Number(query?.get('top')) || 8));
    const days = all(
      `SELECT doc_date AS date, COUNT(*) AS invoices, SUM(total_fils) AS total_fils FROM documents
       WHERE type = 'sale' AND status = 'posted' AND doc_date BETWEEN ? AND ? GROUP BY doc_date ORDER BY doc_date`, from, to);
    const stock = one(`SELECT COALESCE(SUM(CAST(ROUND(l.qty_base * 1.0 / ${PER_BOX} * l.cost_fils) AS INTEGER)), 0) AS cost_fils, COUNT(DISTINCT l.item_id) AS items
       FROM lots l JOIN items i ON i.id = l.item_id WHERE l.qty_base > 0`);
    const near = nearExpiry(90, 12);
    const nearTotal = one(`SELECT COUNT(*) AS lots, COALESCE(SUM(CAST(ROUND(l.qty_base * 1.0 / ${PER_BOX} * l.cost_fils) AS INTEGER)), 0) AS cost_fils
       FROM lots l JOIN items i ON i.id = l.item_id WHERE l.qty_base > 0 AND l.expiry >= ? AND l.expiry <= ?`, now, daysFromNow(90));
    const expired = expiredStock(8);
    const expiredTotal = one(`SELECT COUNT(*) AS lots, COALESCE(SUM(CAST(ROUND(l.qty_base * 1.0 / ${PER_BOX} * l.cost_fils) AS INTEGER)), 0) AS cost_fils
       FROM lots l JOIN items i ON i.id = l.item_id WHERE l.qty_base > 0 AND l.expiry < ?`, now);
    const out = {
      date: now, ai_enabled: aiEnabled(opts.env),
      today: salesSummary(day.date, day.date, day), month: salesSummary(monthStart, now), days,
      period: custom ? salesSummary(from, to) : null, from, to,
      top_items: topItems(custom ? from : daysFromNow(-29), to, topLimit), stock,
      near_expiry: near, near_expiry_total: nearTotal, expired, expired_total: expiredTotal, shortages: shortages(8),
    };
    // بلا صلاحية «رؤية الكلفة والربح»: تُحذف الأرباح والكلف وقيم المخزون بالكلفة.
    const cost = canSeeCost();
    if (!cost) {
      for (const s of [out.today, out.month, out.period]) if (s) { delete s.profit_fils; delete s.profit_with_tax_fils; delete s.cost_fils; delete s.net_fils; }
      delete out.stock.cost_fils;
      for (const list of [out.near_expiry, out.expired]) for (const r of list) delete r.cost_value_fils;
      delete out.near_expiry_total.cost_fils;
      delete out.expired_total.cost_fils;
    }
    // بلا صلاحية «كل الورديات»: لا مجاميع مبيعات لليوم والشهر والفترة ولا رسمها. تبقى التنبيهات والمواد.
    const everyShift = seesAllShifts();
    if (!everyShift) {
      out.today = null; out.month = null; out.period = null; out.days = [];
      for (const r of out.top_items) delete r.total_fils;
    }
    out.can = { cost, all_shifts: everyShift };
    return out;
  });

  router.get('/api/ai/status', () => ({ enabled: aiEnabled(opts.env), model: aiConfig(opts.env).model }));

  // ---------- تعارض الأدوية ----------
  router.post('/api/ai/interactions', async ({ req }) => {
    const body = await readJson(req);
    const items = itemsForAi(body.item_ids);
    if (items.length < 2) throw bad('اختر مادتين على الأقل لفحص التعارض.');
    const data = await callGemini({
      system: `${SAFETY}\nمهمتك فحص التعارضات الدوائية (drug interactions) بين المواد المعطاة. تجاهل المواد غير الدوائية (مستحضرات تجميل، مستلزمات). أعد JSON فقط بهذا الشكل:
{"interactions":[{"a":"اسم المادة الأولى","b":"اسم المادة الثانية","severity":"high|medium|low","effect":"ما الذي يحدث","advice":"ماذا يفعل الصيدلاني"}],"duplicates":["تكرار علاجي إن وجد"],"summary":"جملة واحدة"}
إن لم يوجد تعارض مهم فأعد interactions فارغة واذكر ذلك في summary.`,
      messages: [{ role: 'user', content: `المواد في الفاتورة:\n${describe(items)}` }],
    }, opts);
    const out = jsonOf(data);
    return { items, interactions: out.interactions || [], duplicates: out.duplicates || [], summary: out.summary || '' };
  });

  // ---------- معلومات المادة والإرشاد عند الصرف ----------
  router.post('/api/ai/item-info', async ({ req }) => {
    const body = await readJson(req);
    const [item] = itemsForAi([body.item_id]);
    if (!item) throw bad('المادة غير موجودة');
    const data = await callGemini({
      system: `${SAFETY}\nأعطِ بطاقة معلومات مختصرة عن المادة للصيدلاني عند الصرف. أعد JSON فقط:
{"kind":"دواء|مستحضر عناية|مكمل|مستلزم","uses":["الاستعمالات"],"dose":"الجرعة المعتادة للبالغين وللأطفال إن انطبق","counselling":["نقاط يقولها الصيدلاني للمريض"],"warnings":["تحذيرات وموانع مهمة"],"side_effects":["أشهر الآثار الجانبية"],"pregnancy":"الحمل والرضاعة","storage":"التخزين","confidence":"high|medium|low"}
إن لم تعرف المنتج التجاري فاعتمد على المادة الفعالة، وإن لم تعرف أياً منهما فاجعل confidence منخفضة واذكر ذلك في uses.`,
      messages: [{ role: 'user', content: describe([item]) }],
    }, opts);
    return { item, info: jsonOf(data) };
  });

  // ---------- إرشاد حسب الحالة (مثل حالات البشرة) مع اقتراح من المتوفر ----------
  router.post('/api/ai/counsel', async ({ req }) => {
    const body = await readJson(req);
    const question = String(body.question || '').trim().slice(0, 1500);
    if (!question) throw bad('اكتب الحالة أو السؤال.', 'question');
    const data = await callGemini({
      system: `${SAFETY}\nالصيدلاني يصف حالة زبون (مثل مشكلة في البشرة أو عرض بسيط) ويريد إرشاداً. أعد JSON فقط:
{"assessment":"تقدير مختصر للحالة","ask":["أسئلة يسألها الصيدلاني للزبون"],"advice":["نصائح وإرشادات"],"red_flags":["علامات تستدعي التحويل إلى الطبيب"],"ingredients":[{"name":"المادة الفعالة أو نوع المنتج بالإنجليزية كما يظهر في أسماء المنتجات","why":"سبب الاقتراح"}]}
اقترح 3 إلى 6 مواد فعالة أو أنواع منتجات تُصرف بلا وصفة. لا تقترح أدوية تحتاج وصفة إلا مع ذكر ذلك.`,
      messages: [{ role: 'user', content: question }],
    }, opts);
    const out = jsonOf(data);
    // البرنامج يبحث عن المقترحات في المخزون المتوفر فعلاً.
    const ingredients = (out.ingredients || []).slice(0, 8).map((g) => ({
      ...g,
      available: String(g.name || '').length >= 3 ? stockSearch(String(g.name).split(/[\s/(,]+/)[0], 6).filter((x) => x.boxes > 0) : [],
    }));
    return { assessment: out.assessment || '', ask: out.ask || [], advice: out.advice || [], red_flags: out.red_flags || [], ingredients };
  });

  // ---------- اسأل المساعد: حسابات وتقارير من بيانات الصيدلية ----------
  const tools = [
    { name: 'sales_summary', description: 'ملخص المبيعات بين تاريخين: عدد الفواتير، الإجمالي، الضريبة، الكلفة، الربح، المرتجعات. المبالغ بالدينار.', input_schema: { type: 'object', properties: { from: { type: 'string', description: 'YYYY-MM-DD' }, to: { type: 'string', description: 'YYYY-MM-DD' } }, required: ['from', 'to'] } },
    { name: 'sales_by_day', description: 'المبيعات لكل يوم بين تاريخين.', input_schema: { type: 'object', properties: { from: { type: 'string' }, to: { type: 'string' } }, required: ['from', 'to'] } },
    { name: 'top_items', description: 'الأكثر مبيعاً بالقيمة بين تاريخين.', input_schema: { type: 'object', properties: { from: { type: 'string' }, to: { type: 'string' }, limit: { type: 'integer' } }, required: ['from', 'to'] } },
    { name: 'near_expiry', description: 'تشغيلات تنتهي خلال عدد أيام، مع الكمية وقيمة الكلفة.', input_schema: { type: 'object', properties: { days: { type: 'integer' } }, required: ['days'] } },
    { name: 'expired_stock', description: 'مخزون منتهي الصلاحية ما زال له رصيد.', input_schema: { type: 'object', properties: {} } },
    { name: 'shortages', description: 'مواد بيعت في آخر 60 يوماً ورصيدها الآن صفر.', input_schema: { type: 'object', properties: {} } },
    { name: 'stock_search', description: 'بحث عن مادة بالاسم التجاري أو المادة الفعالة مع رصيدها وسعرها.', input_schema: { type: 'object', properties: { q: { type: 'string' } }, required: ['q'] } },
    { name: 'purchases_summary', description: 'ملخص المشتريات بين تاريخين مع أكبر الموردين.', input_schema: { type: 'object', properties: { from: { type: 'string' }, to: { type: 'string' } }, required: ['from', 'to'] } },
  ];
  const money = (rows, keys) => rows.map((r) => Object.fromEntries(Object.entries(r).map(([k, v]) => (keys.includes(k) ? [k.replace('_fils', '_jod'), jod(v)] : [k, typeof v === 'number' ? Math.round(v * 1000) / 1000 : v]))));
  const date = (v, fallback) => (/^\d{4}-\d{2}-\d{2}$/.test(String(v)) ? v : fallback);
  function runTool(name, input) {
    const now = iso(new Date());
    const from = date(input.from, daysFromNow(-29));
    const to = date(input.to, now);
    const limit = Math.min(Math.max(Number(input.limit) || 10, 1), 30);
    if (name === 'sales_summary') return money([salesSummary(from, to)], ['total_fils', 'tax_fils', 'cost_fils', 'returns_fils', 'profit_fils', 'profit_with_tax_fils'])[0];
    if (name === 'sales_by_day') return money(all(`SELECT doc_date AS date, COUNT(*) AS invoices, SUM(total_fils) AS total_fils FROM documents WHERE type = 'sale' AND status = 'posted' AND doc_date BETWEEN ? AND ? GROUP BY doc_date ORDER BY doc_date LIMIT 100`, from, to), ['total_fils']);
    if (name === 'top_items') return money(topItems(from, to, limit), ['total_fils']);
    if (name === 'near_expiry') return money(nearExpiry(Math.min(Math.max(Number(input.days) || 90, 1), 730), 30), ['sale_fils', 'cost_value_fils']);
    if (name === 'expired_stock') return money(expiredStock(30), ['cost_value_fils']);
    if (name === 'shortages') return money(shortages(30), []);
    if (name === 'stock_search') return money(stockSearch(String(input.q || '').slice(0, 60)), ['sale_fils']);
    if (name === 'purchases_summary') {
      const head = one(`SELECT COUNT(*) AS invoices, COALESCE(SUM(total_fils), 0) AS total_fils FROM documents WHERE type IN ('purchase','stock_in') AND status = 'posted' AND doc_date BETWEEN ? AND ?`, from, to);
      const suppliers = all(`SELECT s.name, COUNT(*) AS invoices, SUM(d.total_fils) AS total_fils FROM documents d JOIN suppliers s ON s.id = d.supplier_id WHERE d.type IN ('purchase','stock_in') AND d.status = 'posted' AND d.doc_date BETWEEN ? AND ? GROUP BY s.id ORDER BY total_fils DESC LIMIT 10`, from, to);
      return { ...money([head], ['total_fils'])[0], suppliers: money(suppliers, ['total_fils']) };
    }
    throw new Error('أداة غير معروفة');
  }

  router.post('/api/ai/ask', async ({ req }) => {
    const body = await readJson(req);
    const question = String(body.question || '').trim().slice(0, 1500);
    if (!question) throw bad('اكتب سؤالك.', 'question');
    const history = (Array.isArray(body.history) ? body.history : []).slice(-6)
      .filter((m) => ['user', 'assistant'].includes(m.role) && m.text)
      .map((m) => ({ role: m.role, content: String(m.text).slice(0, 3000) }));
    const answer = await runWithTools({
      system: `${SAFETY}\nتاريخ اليوم ${iso(new Date())}. تجيب عن أسئلة الصيدلاني عن مبيعاته ومشترياته ومخزونه، وعن الأسئلة الدوائية العامة. للأرقام استخدم الأدوات دائماً ولا تخترع رقماً. المبالغ بالدينار الأردني بثلاث خانات عشرية. اعرض الجواب نصاً بسيطاً: فقرات قصيرة وقوائم بشرطة، بلا جداول وبلا رموز تنسيق.`,
      messages: [...history, { role: 'user', content: question }], tools, run: runTool,
    }, opts);
    return { answer };
  });

  // ---------- قراءة فاتورة المورد من صورة ----------
  router.post('/api/ai/read-invoice', async ({ req }) => {
    const body = await readJson(req, 9_000_000);
    const media = String(body.media_type || '');
    const image = String(body.image_base64 || '');
    if (!['image/jpeg', 'image/png', 'image/webp'].includes(media) || !image) throw bad('أرفق صورة الفاتورة بصيغة JPG أو PNG.');
    const data = await callGemini({
      maxTokens: 4000,
      system: `أنت تقرأ صورة فاتورة مورد أدوية في الأردن لإدخالها في برنامج صيدلية. انقل ما هو مكتوب فقط ولا تخمّن: الحقل غير الواضح اتركه null. أعد JSON فقط:
{"supplier":"اسم المورد","ref_no":"رقم الفاتورة","date":"YYYY-MM-DD","total":0,"lines":[{"name":"اسم المادة كما كُتب","barcode":null,"qty":0,"bonus":0,"cost":0,"discount_pct":0,"tax_pct":null,"expiry":"YYYY-MM-DD","sale":null}],"notes":"أي ملاحظة عن وضوح الصورة"}
cost هو سعر شراء العلبة قبل الخصم والضريبة بالدينار. expiry إن كُتب شهراً وسنة فقط فاجعله اليوم الأول من الشهر.`,
      messages: [{ role: 'user', content: [{ type: 'image', source: { type: 'base64', media_type: media, data: image } }, { type: 'text', text: 'اقرأ هذه الفاتورة.' }] }],
    }, opts);
    const out = jsonOf(data);
    // مطابقة المورد والمواد مع المعرَّف في البرنامج. الصيدلاني يراجع قبل الإدخال.
    const supplierName = String(out.supplier || '').trim();
    const supplier = supplierName
      ? one('SELECT id, name FROM suppliers WHERE name = ?', supplierName) || one('SELECT id, name FROM suppliers WHERE name LIKE ? LIMIT 1', `%${supplierName.split(/\s+/).slice(0, 2).join('%')}%`)
      : null;
    const lines = (Array.isArray(out.lines) ? out.lines : []).slice(0, 80).map((l) => {
      const name = String(l.name || '').trim();
      let matches = [];
      if (l.barcode) matches = all('SELECT i.id, i.name FROM items i JOIN item_barcodes b ON b.item_id = i.id WHERE b.barcode = ? LIMIT 1', String(l.barcode));
      const words = name.split(/\s+/).filter(Boolean);
      for (let n = Math.min(words.length, 4); n >= 1 && !matches.length; n--) {
        matches = all('SELECT id, name FROM items WHERE is_active = 1 AND name LIKE ? ORDER BY LENGTH(name) LIMIT 5', `${words.slice(0, n).join('%')}%`);
      }
      return { name, qty: Number(l.qty) || 0, bonus: Number(l.bonus) || 0, cost: Number(l.cost) || 0, discount_pct: Number(l.discount_pct) || 0, expiry: /^\d{4}-\d{2}-\d{2}$/.test(l.expiry || '') ? l.expiry : '', sale: Number(l.sale) || 0, matches };
    });
    return { supplier_name: supplierName, supplier, ref_no: out.ref_no ? String(out.ref_no) : '', date: /^\d{4}-\d{2}-\d{2}$/.test(out.date || '') ? out.date : '', total: Number(out.total) || 0, notes: out.notes || '', lines };
  });
}
