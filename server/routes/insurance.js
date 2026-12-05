// التأمين والمرضى: الشركات وفئاتها (نسبة تحمّل المريض وخصم الشركة)، المرضى، والمطالبات الشهرية.
import { RECEIVABLES_SQL } from './accounts.js';
import { audit, tx, getSetting, setSetting } from '../db.js';
import { bad, notFound, intParam, readJson, HttpError } from '../http.js';
import { currentUser, currentUserName } from '../context.js';

// تعريف شركات التأمين (إضافة، تعديل، حذف) للمدير فقط.
const adminOnly = () => {
  const me = currentUser();
  if (me && me.role !== 'admin') throw new HttpError(403, 'تعريف شركات التأمين وتعديلها وحذفها للمدير فقط.');
};

const pct = (v, label) => {
  const n = Number(v) || 0;
  if (n < 0 || n > 100) throw bad(`${label} يجب أن تكون بين 0 و100`);
  return n;
};
const isDate = (v) => /^\d{4}-\d{2}-\d{2}$/.test(v || '');

export function registerInsurance(router, db) {
  const all = (sql, ...a) => db.prepare(sql).all(...a);
  const one = (sql, ...a) => db.prepare(sql).get(...a);
  // ذمة كل شركة: رصيدها الافتتاحي (المنقول من Smart) + مبيعات الذمم عليها − مردوداتها − المقبوض منها.
  const companies = () => {
    const balances = new Map(all(`SELECT party_name, opening_fils + sales_fils - returns_fils - received_fils AS balance_fils FROM (${RECEIVABLES_SQL})`).map((r) => [String(r.party_name).toLowerCase(), r.balance_fils]));
    return all('SELECT * FROM insurance_companies ORDER BY is_active DESC, name').map((c) => ({ ...c, balance_fils: balances.get(c.name.toLowerCase()) || 0,
      classes: all('SELECT * FROM insurance_classes WHERE company_id = ? ORDER BY name', c.id) }));
  };
  const SHARES = [0, 15, 20, 25, 30, 35, 40];
  router.get('/api/insurance/sale-settings', () => ({ discount_pct: Number(getSetting(db, 'insurance_discount_pct', '6')) || 0, shares: SHARES }));
  router.put('/api/insurance/sale-settings', async ({ req }) => {
    setSetting(db, 'insurance_discount_pct', String(pct((await readJson(req)).discount_pct, 'خصم شركات التأمين')));
    return { discount_pct: Number(getSetting(db, 'insurance_discount_pct', '6')) || 0, shares: SHARES };
  });

  router.get('/api/insurance/companies', companies);

  router.post('/api/insurance/companies', async ({ req }) => {
    adminOnly();
    const b = await readJson(req);
    const name = String(b.name ?? '').trim();
    if (!name) throw bad('اكتب اسم شركة التأمين', 'name');
    if (one('SELECT 1 FROM insurance_companies WHERE name = ? COLLATE NOCASE', name)) throw bad('الشركة معرَّفة من قبل', 'name');
    const id = Number(db.prepare('INSERT INTO insurance_companies (name, phone, notes) VALUES (?, ?, ?)').run(name, String(b.phone ?? '').trim() || null, String(b.notes ?? '').trim() || null).lastInsertRowid);
    // فئة افتراضية حتى تُستخدم الشركة فوراً.
    db.prepare("INSERT INTO insurance_classes (company_id, name, copay_pct) VALUES (?, 'عام', ?)").run(id, pct(b.copay_pct, 'نسبة التحمّل'));
    return companies().find((c) => c.id === id);
  });

  router.put('/api/insurance/companies/:id', async ({ req, params }) => {
    adminOnly();
    const id = intParam(params.id);
    const b = await readJson(req);
    const name = String(b.name ?? '').trim();
    if (!name) throw bad('اكتب اسم شركة التأمين', 'name');
    if (one('SELECT 1 FROM insurance_companies WHERE name = ? COLLATE NOCASE AND id <> ?', name, id)) throw bad('الاسم مستخدم لشركة أخرى', 'name');
    const before = one('SELECT name FROM insurance_companies WHERE id = ?', id);
    if (!before) throw notFound('الشركة غير موجودة');
    tx(db, () => {
      db.prepare('UPDATE insurance_companies SET name = ?, phone = ?, notes = ?, is_active = ? WHERE id = ?').run(name, String(b.phone ?? '').trim() || null, String(b.notes ?? '').trim() || null, b.is_active === false ? 0 : 1, id);
      // تغيير الاسم ينتقل إلى الفواتير والسندات والرصيد المنقول حتى تبقى ذمة الشركة باسمها الجديد.
      if (before.name !== name) {
        const old = before.name.toLowerCase();
        db.prepare('UPDATE documents SET party_name = ? WHERE insurance_company_id = ? OR lower(party_name) = ?').run(name, id, old);
        db.prepare("UPDATE cash_vouchers SET party_name = ? WHERE kind = 'customer' AND lower(party_name) = ?").run(name, old);
        db.prepare("UPDATE account_openings SET party_name = ? WHERE kind = 'customer' AND lower(party_name) = ?").run(name, old);
        db.prepare('UPDATE parties SET name = ? WHERE lower(name) = ?').run(name, old);
        audit(db, { entity: 'insurance_companies', entityId: id, action: 'rename', before: { name: before.name }, after: { name } });
      }
    });
    return companies().find((c) => c.id === id);
  });

  router.delete('/api/insurance/companies/:id', ({ params }) => {
    adminOnly();
    const id = intParam(params.id);
    const c = companies().find((x) => x.id === id);
    if (!c) throw notFound('الشركة غير موجودة');
    const used = one('SELECT (SELECT COUNT(*) FROM documents WHERE insurance_company_id = ?) AS docs, (SELECT COUNT(*) FROM insurance_claims WHERE company_id = ?) AS claims, (SELECT COUNT(*) FROM patients WHERE company_id = ?) AS patients', id, id, id);
    if (used.docs || used.claims) throw bad(`لا تُحذف «${c.name}»: عليها ${used.docs} فاتورة و${used.claims} مطالبة. أوقفها بدلاً من الحذف فتختفي من البيع وتبقى حساباتها.`);
    if (c.balance_fils) throw bad(`لا تُحذف «${c.name}»: عليها ذمة غير مسدَّدة. أوقفها بدلاً من الحذف.`);
    if (used.patients) throw bad(`لا تُحذف «${c.name}»: ${used.patients} مريض مسجَّل عليها. انقلهم إلى شركة أخرى أولاً.`);
    tx(db, () => {
      db.prepare('DELETE FROM insurance_classes WHERE company_id = ?').run(id);
      db.prepare('DELETE FROM insurance_companies WHERE id = ?').run(id);
      audit(db, { entity: 'insurance_companies', entityId: id, action: 'delete', before: { name: c.name } });
    });
    return { ok: true };
  });

  router.post('/api/insurance/companies/:id/classes', async ({ req, params }) => {
    const companyId = intParam(params.id);
    const b = await readJson(req);
    const name = String(b.name ?? '').trim();
    if (!name) throw bad('اكتب اسم الفئة', 'name');
    const copay = pct(b.copay_pct, 'نسبة التحمّل');
    const disc = pct(b.discount_pct, 'خصم الشركة');
    if (b.id) db.prepare('UPDATE insurance_classes SET name = ?, copay_pct = ?, discount_pct = ? WHERE id = ? AND company_id = ?').run(name, copay, disc, Number(b.id), companyId);
    else {
      if (one('SELECT 1 FROM insurance_classes WHERE company_id = ? AND name = ?', companyId, name)) throw bad('الفئة موجودة لهذه الشركة', 'name');
      db.prepare('INSERT INTO insurance_classes (company_id, name, copay_pct, discount_pct) VALUES (?, ?, ?, ?)').run(companyId, name, copay, disc);
    }
    return companies().find((c) => c.id === companyId);
  });

  // ---------- المرضى ----------
  const PATIENT = `SELECT p.*, c.name AS company_name, k.name AS class_name, k.copay_pct,
                          (SELECT COALESCE(SUM(points), 0) FROM loyalty_moves WHERE patient_id = p.id) AS points FROM patients p
                   LEFT JOIN insurance_companies c ON c.id = p.company_id LEFT JOIN insurance_classes k ON k.id = p.class_id`;
  router.get('/api/patients', ({ query }) => {
    const q = `%${(query.get('q') || '').trim()}%`;
    return all(`${PATIENT} WHERE p.is_active = 1 AND (p.name LIKE ? OR p.phone LIKE ? OR p.card_no LIKE ?) ORDER BY p.name LIMIT 100`, q, q, q);
  });
  function cleanPatient(b) {
    const name = String(b.name ?? '').trim();
    if (!name) throw bad('اكتب اسم المريض', 'name');
    const companyId = Number(b.company_id) || null;
    const classId = companyId ? Number(b.class_id) || null : null;
    if (classId && !one('SELECT 1 FROM insurance_classes WHERE id = ? AND company_id = ?', classId, companyId)) throw bad('الفئة لا تتبع هذه الشركة', 'class_id');
    return [name, String(b.phone ?? '').trim() || null, companyId, classId, String(b.card_no ?? '').trim() || null, pct(b.discount_pct, 'خصم المريض'), String(b.notes ?? '').trim() || null];
  }
  router.post('/api/patients', async ({ req }) => {
    const v = cleanPatient(await readJson(req));
    const id = Number(db.prepare('INSERT INTO patients (name, phone, company_id, class_id, card_no, discount_pct, notes) VALUES (?, ?, ?, ?, ?, ?, ?)').run(...v).lastInsertRowid);
    return one(`${PATIENT} WHERE p.id = ?`, id);
  });
  router.put('/api/patients/:id', async ({ req, params }) => {
    const id = intParam(params.id);
    const b = await readJson(req);
    const r = db.prepare('UPDATE patients SET name = ?, phone = ?, company_id = ?, class_id = ?, card_no = ?, discount_pct = ?, notes = ?, is_active = ? WHERE id = ?').run(...cleanPatient(b), b.is_active === false ? 0 : 1, id);
    if (!r.changes) throw notFound('المريض غير موجود');
    return one(`${PATIENT} WHERE p.id = ?`, id);
  });
  router.get('/api/patients/:id/history', ({ params }) => {
    const id = intParam(params.id);
    return {
      invoices: all("SELECT id, number, doc_date, total_fils, insurance_fils FROM documents WHERE patient_id = ? AND type = 'sale' AND status = 'posted' ORDER BY id DESC LIMIT 50", id),
      items: all(
        `SELECT i.name, COUNT(DISTINCT d.id) AS times, MAX(d.doc_date) AS last_date FROM document_lines l JOIN documents d ON d.id = l.document_id JOIN items i ON i.id = l.item_id
         WHERE d.patient_id = ? AND d.type = 'sale' AND d.status = 'posted' GROUP BY i.id ORDER BY last_date DESC LIMIT 50`, id),
    };
  });

  // ---------- نقاط الولاء ----------
  const loyalty = () => ({ enabled: getSetting(db, 'loyalty_enabled', '0') === '1', rate: Number(getSetting(db, 'loyalty_rate', '1')), value_fils: Number(getSetting(db, 'loyalty_value_fils', '10')) });
  router.get('/api/loyalty/settings', loyalty);
  router.put('/api/loyalty/settings', async ({ req }) => {
    const b = await readJson(req);
    const rate = Number(b.rate);
    const value = Math.round(Number(b.value_fils));
    if (!(rate >= 0 && rate <= 1000)) throw bad('النقاط لكل دينار رقم من 0 فأكثر', 'rate');
    if (!(value >= 0 && value <= 100000)) throw bad('قيمة النقطة بالفلس رقم من 0 فأكثر', 'value_fils');
    setSetting(db, 'loyalty_enabled', b.enabled ? '1' : '0');
    setSetting(db, 'loyalty_rate', rate);
    setSetting(db, 'loyalty_value_fils', value);
    return loyalty();
  });
  // تعديل يدوي لرصيد النقاط (هدية أو تصحيح).
  router.post('/api/patients/:id/points', async ({ req, params }) => {
    const id = intParam(params.id);
    const b = await readJson(req);
    const points = Math.round(Number(b.points));
    if (!Number.isFinite(points) || !points) throw bad('اكتب عدد النقاط (موجب للإضافة، سالب للخصم)', 'points');
    if (!one('SELECT 1 FROM patients WHERE id = ?', id)) throw notFound('المريض غير موجود');
    db.prepare('INSERT INTO loyalty_moves (patient_id, points, note) VALUES (?, ?, ?)').run(id, points, String(b.note ?? '').trim() || 'تعديل يدوي');
    audit(db, { entity: 'patients', entityId: id, action: 'points', after: { points } });
    return one(`${PATIENT} WHERE p.id = ?`, id);
  });

  // ---------- المطالبات ----------
  const UNCLAIMED = `FROM documents d LEFT JOIN insurance_classes k ON k.id = d.insurance_class_id LEFT JOIN patients p ON p.id = d.patient_id
                     WHERE d.type = 'sale' AND d.status = 'posted' AND d.insurance_company_id = :company AND d.claim_id IS NULL AND d.insurance_fils > 0 AND d.doc_date BETWEEN :from AND :to`;
  const LINES = `SELECT d.id, d.number, d.doc_date, COALESCE(p.name, d.party_name) AS patient, p.card_no, k.name AS class_name, d.approval_no, d.total_fils, d.insurance_fils,
                        CAST(ROUND(d.insurance_fils * COALESCE(k.discount_pct, 0) / 100.0) AS INTEGER) AS discount_fils`;

  router.get('/api/insurance/unclaimed', ({ query }) => {
    const bind = { company: Number(query.get('company_id')), from: isDate(query.get('from')) ? query.get('from') : '2000-01-01', to: isDate(query.get('to')) ? query.get('to') : '2999-12-31' };
    const rows = all(`${LINES} ${UNCLAIMED} ORDER BY d.doc_date, d.id`, bind);
    const gross = rows.reduce((s, r) => s + r.insurance_fils, 0);
    const discount = rows.reduce((s, r) => s + r.discount_fils, 0);
    return { rows, gross_fils: gross, discount_fils: discount, total_fils: gross - discount };
  });

  router.get('/api/insurance/claims', () =>
    all(`SELECT c.*, i.name AS company_name, c.total_fils - c.collected_fils - c.rejected_fils AS due_fils FROM insurance_claims c JOIN insurance_companies i ON i.id = c.company_id ORDER BY c.id DESC LIMIT 300`));

  router.get('/api/insurance/claims/:id', ({ params }) => {
    const id = intParam(params.id);
    const claim = one('SELECT c.*, i.name AS company_name FROM insurance_claims c JOIN insurance_companies i ON i.id = c.company_id WHERE c.id = ?', id);
    if (!claim) throw notFound('المطالبة غير موجودة');
    const rows = all(`${LINES} FROM documents d LEFT JOIN insurance_classes k ON k.id = d.insurance_class_id LEFT JOIN patients p ON p.id = d.patient_id WHERE d.claim_id = ? ORDER BY d.doc_date, d.id`, id);
    return { ...claim, due_fils: claim.total_fils - claim.collected_fils - claim.rejected_fils, rows };
  });

  // إنشاء مطالبة: تجمع فواتير التأمين غير المطالَب بها للشركة في الفترة.
  router.post('/api/insurance/claims', async ({ req }) => {
    const b = await readJson(req);
    const bind = { company: Number(b.company_id), from: b.from, to: b.to };
    if (!one('SELECT 1 FROM insurance_companies WHERE id = ?', bind.company)) throw bad('اختر شركة التأمين', 'company_id');
    if (!isDate(b.from) || !isDate(b.to) || b.from > b.to) throw bad('حدد فترة صحيحة', 'from');
    const id = tx(db, () => {
      const rows = all(`${LINES} ${UNCLAIMED}`, bind);
      if (!rows.length) throw bad('لا فواتير تأمين غير مطالَب بها لهذه الشركة في الفترة.');
      const gross = rows.reduce((s, r) => s + r.insurance_fils, 0);
      const discount = rows.reduce((s, r) => s + r.discount_fils, 0);
      const seq = Number(getSetting(db, 'seq_claim', '0')) + 1;
      setSetting(db, 'seq_claim', seq);
      const claimId = Number(db.prepare('INSERT INTO insurance_claims (company_id, number, from_date, to_date, invoices, gross_fils, discount_fils, total_fils, notes, user_name) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
        .run(bind.company, `CLM-${String(seq).padStart(5, '0')}`, b.from, b.to, rows.length, gross, discount, gross - discount, String(b.notes ?? '').trim() || null, currentUserName()).lastInsertRowid);
      const mark = db.prepare('UPDATE documents SET claim_id = ? WHERE id = ?');
      for (const r of rows) mark.run(claimId, r.id);
      audit(db, { entity: 'insurance_claims', entityId: claimId, action: 'create', after: { invoices: rows.length, total_fils: gross - discount } });
      return claimId;
    });
    return one('SELECT * FROM insurance_claims WHERE id = ?', id);
  });

  // تسجيل التحصيل والمرفوض على المطالبة.
  router.put('/api/insurance/claims/:id', async ({ req, params }) => {
    const id = intParam(params.id);
    const claim = one('SELECT * FROM insurance_claims WHERE id = ?', id);
    if (!claim) throw notFound('المطالبة غير موجودة');
    const b = await readJson(req);
    const collected = Math.round(Number(b.collected_fils));
    const rejected = Math.round(Number(b.rejected_fils));
    if (!Number.isFinite(collected) || collected < 0 || !Number.isFinite(rejected) || rejected < 0) throw bad('اكتب مبالغ صحيحة');
    if (collected + rejected > claim.total_fils) throw bad('المحصَّل والمرفوض معاً أكبر من قيمة المطالبة');
    const status = collected + rejected === claim.total_fils ? 'closed' : collected + rejected > 0 ? 'partial' : 'sent';
    db.prepare('UPDATE insurance_claims SET collected_fils = ?, rejected_fils = ?, status = ?, notes = ? WHERE id = ?').run(collected, rejected, status, String(b.notes ?? claim.notes ?? '').trim() || null, id);
    audit(db, { entity: 'insurance_claims', entityId: id, action: 'update', after: { collected_fils: collected, rejected_fils: rejected, status } });
    return one('SELECT * FROM insurance_claims WHERE id = ?', id);
  });

  // إلغاء مطالبة لم يُسجَّل عليها تحصيل: تعود فواتيرها غير مطالَب بها.
  router.delete('/api/insurance/claims/:id', ({ params }) => {
    const id = intParam(params.id);
    const claim = one('SELECT * FROM insurance_claims WHERE id = ?', id);
    if (!claim) throw notFound('المطالبة غير موجودة');
    if (claim.collected_fils || claim.rejected_fils) throw bad('سُجّل على المطالبة تحصيل أو رفض، فلا تُلغى.');
    tx(db, () => {
      db.prepare('UPDATE documents SET claim_id = NULL WHERE claim_id = ?').run(id);
      db.prepare('DELETE FROM insurance_claims WHERE id = ?').run(id);
      audit(db, { entity: 'insurance_claims', entityId: id, action: 'delete', before: { number: claim.number } });
    });
    return { ok: true };
  });
}
