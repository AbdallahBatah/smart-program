import { audit, getSetting, setSetting } from '../db.js';
import { bad, notFound, intParam, readJson } from '../http.js';

// القوائم البسيطة: اسم فقط.
const SIMPLE = {
  categories: { table: 'categories', label: 'التصنيف', itemColumn: 'category_id' },
  shelves: { table: 'shelves', label: 'موقع الرف', itemColumn: 'shelf_id' },
  'scientific-names': { table: 'scientific_names', label: 'الاسم العلمي', itemColumn: 'scientific_id' },
};

function cleanName(value, label) {
  const name = String(value ?? '').trim();
  if (!name) throw bad(`اكتب ${label}`, 'name');
  if (name.length > 200) throw bad(`${label} طويل جداً`, 'name');
  return name;
}

function isUniqueError(err) {
  return /UNIQUE constraint failed/.test(String(err.message));
}

export function registerLookups(router, db) {
  router.get('/api/lookups', () => ({
    taxes: db.prepare('SELECT * FROM tax_rates ORDER BY rate_pct').all(),
    categories: db.prepare('SELECT * FROM categories ORDER BY name').all(),
    shelves: db.prepare('SELECT * FROM shelves ORDER BY name').all(),
    scientific_names: db.prepare('SELECT * FROM scientific_names ORDER BY name').all(),
    suppliers: db.prepare('SELECT * FROM suppliers ORDER BY name').all(),
    settings: {
      pharmacy_name: getSetting(db, 'pharmacy_name', ''),
      pharmacy_logo: getSetting(db, 'pharmacy_logo', ''),
      pharmacy_phone: getSetting(db, 'pharmacy_phone', ''),
      pharmacy_address: getSetting(db, 'pharmacy_address', ''),
      price_round_fils: Number(getSetting(db, 'price_round_fils', '10')),
    },
  }));

  for (const [path, def] of Object.entries(SIMPLE)) {
    router.post(`/api/${path}`, async ({ req }) => {
      const name = cleanName((await readJson(req)).name, def.label);
      try {
        const { lastInsertRowid } = db.prepare(`INSERT INTO ${def.table} (name) VALUES (?)`).run(name);
        audit(db, { entity: def.table, entityId: Number(lastInsertRowid), action: 'create', after: { name } });
        return { id: Number(lastInsertRowid), name };
      } catch (err) {
        if (isUniqueError(err)) throw bad(`${def.label} «${name}» موجود مسبقاً`, 'name');
        throw err;
      }
    });

    router.put(`/api/${path}/:id`, async ({ req, params }) => {
      const id = intParam(params.id);
      const before = db.prepare(`SELECT * FROM ${def.table} WHERE id = ?`).get(id);
      if (!before) throw notFound();
      const name = cleanName((await readJson(req)).name, def.label);
      try {
        db.prepare(`UPDATE ${def.table} SET name = ? WHERE id = ?`).run(name, id);
      } catch (err) {
        if (isUniqueError(err)) throw bad(`${def.label} «${name}» موجود مسبقاً`, 'name');
        throw err;
      }
      audit(db, { entity: def.table, entityId: id, action: 'update', before, after: { id, name } });
      return { id, name };
    });

    router.delete(`/api/${path}/:id`, ({ params }) => {
      const id = intParam(params.id);
      const before = db.prepare(`SELECT * FROM ${def.table} WHERE id = ?`).get(id);
      if (!before) throw notFound();
      const { n } = db.prepare(`SELECT COUNT(*) AS n FROM items WHERE ${def.itemColumn} = ?`).get(id);
      if (n > 0) throw bad(`لا يمكن الحذف: ${def.label} مستخدم في ${n} مادة`);
      db.prepare(`DELETE FROM ${def.table} WHERE id = ?`).run(id);
      audit(db, { entity: def.table, entityId: id, action: 'delete', before });
      return { ok: true };
    });
  }

  // الموردون
  const supplierFields = (body) => ({
    name: cleanName(body.name, 'اسم المورد'),
    phone: String(body.phone ?? '').trim() || null,
    notes: String(body.notes ?? '').trim() || null,
    is_active: body.is_active === false || body.is_active === 0 ? 0 : 1,
  });

  router.post('/api/suppliers', async ({ req }) => {
    const s = supplierFields(await readJson(req));
    try {
      const { lastInsertRowid } = db
        .prepare('INSERT INTO suppliers (name, phone, notes, is_active) VALUES (?, ?, ?, ?)')
        .run(s.name, s.phone, s.notes, s.is_active);
      const id = Number(lastInsertRowid);
      audit(db, { entity: 'suppliers', entityId: id, action: 'create', after: s });
      return { id, ...s };
    } catch (err) {
      if (isUniqueError(err)) throw bad(`المورد «${s.name}» موجود مسبقاً`, 'name');
      throw err;
    }
  });

  router.put('/api/suppliers/:id', async ({ req, params }) => {
    const id = intParam(params.id);
    const before = db.prepare('SELECT * FROM suppliers WHERE id = ?').get(id);
    if (!before) throw notFound();
    const s = supplierFields(await readJson(req));
    try {
      db.prepare('UPDATE suppliers SET name = ?, phone = ?, notes = ?, is_active = ? WHERE id = ?').run(
        s.name, s.phone, s.notes, s.is_active, id
      );
    } catch (err) {
      if (isUniqueError(err)) throw bad(`المورد «${s.name}» موجود مسبقاً`, 'name');
      throw err;
    }
    audit(db, { entity: 'suppliers', entityId: id, action: 'update', before, after: s });
    return { id, ...s };
  });

  router.delete('/api/suppliers/:id', ({ params }) => {
    const id = intParam(params.id);
    const before = db.prepare('SELECT * FROM suppliers WHERE id = ?').get(id);
    if (!before) throw notFound();
    const { n } = db.prepare('SELECT COUNT(*) AS n FROM items WHERE supplier_id = ?').get(id);
    if (n > 0) throw bad(`لا يمكن الحذف: المورد مرتبط بـ ${n} مادة. يمكنك إيقافه بدل حذفه.`);
    db.prepare('DELETE FROM suppliers WHERE id = ?').run(id);
    audit(db, { entity: 'suppliers', entityId: id, action: 'delete', before });
    return { ok: true };
  });

  // قواعد التسعير لكل فئة ضريبة
  router.put('/api/taxes/:id', async ({ req, params }) => {
    const id = intParam(params.id);
    const before = db.prepare('SELECT * FROM tax_rates WHERE id = ?').get(id);
    if (!before) throw notFound();
    const body = await readJson(req);
    const margin = Number(body.margin_pct);
    if (!Number.isFinite(margin) || margin < 0 || margin > 500) throw bad('نسبة الربح غير صحيحة', 'margin_pct');
    if (!['multiply', 'add', 'none'].includes(body.price_method)) throw bad('طريقة التسعير غير صحيحة', 'price_method');
    db.prepare('UPDATE tax_rates SET margin_pct = ?, price_method = ? WHERE id = ?').run(margin, body.price_method, id);
    const after = db.prepare('SELECT * FROM tax_rates WHERE id = ?').get(id);
    audit(db, { entity: 'tax_rates', entityId: id, action: 'update', before, after });
    return after;
  });

  router.put('/api/settings', async ({ req }) => {
    const body = await readJson(req, 1_500_000);
    // الشعار يُحفظ صورة مصغّرة (data URL) ويظهر في القائمة وعلى كل المطبوعات. نص فارغ يحذفه.
    if (body.pharmacy_logo !== undefined) {
      const logo = String(body.pharmacy_logo || '');
      if (logo && !/^data:image\/(png|jpeg|webp);base64,[A-Za-z0-9+/=]+$/.test(logo)) throw bad('الشعار يجب أن يكون صورة PNG أو JPG', 'pharmacy_logo');
      if (logo.length > 700_000) throw bad('صورة الشعار كبيرة. اختر صورة أصغر.', 'pharmacy_logo');
      setSetting(db, 'pharmacy_logo', logo);
    }
    for (const key of ['pharmacy_phone', 'pharmacy_address']) {
      if (body[key] !== undefined) setSetting(db, key, String(body[key] || '').trim().slice(0, 200));
    }
    if (body.pharmacy_name !== undefined) {
      setSetting(db, 'pharmacy_name', cleanName(body.pharmacy_name, 'اسم الصيدلية'));
    }
    if (body.price_round_fils !== undefined) {
      const step = Number(body.price_round_fils);
      if (![1, 5, 10, 50].includes(step)) throw bad('قيمة التقريب غير صحيحة', 'price_round_fils');
      setSetting(db, 'price_round_fils', step);
    }
    return { ok: true };
  });
}
