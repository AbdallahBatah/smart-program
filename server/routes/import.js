import { importSmartParties, importSmartInsurers } from './insights.js';
import { DatabaseSync } from 'node:sqlite';
// استيراد بيانات Smart Pharmacy من داخل البرنامج: يُرفع ملف النسخة الاحتياطية (.dmp) من المتصفح مباشرة إلى الخادم.
// الملف لا يُحفظ على القرص ولا يُرفع إلى GitHub. كلمات المرور ومفتاح الفوترة داخله لا تُنقل.
import { readFileSync, unlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomBytes } from 'node:crypto';
import { bad, HttpError } from '../http.js';
import { tx, audit } from '../db.js';
import { prepareSmartDump, applySmartDump, prepareSmartBalances, applySmartBalances } from '../import/smart-dump.js';

const LIMIT = 80_000_000;

function readRaw(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', (c) => {
      size += c.length;
      if (size > LIMIT) { reject(new HttpError(413, 'الملف أكبر من 80 ميغابايت')); req.destroy(); return; }
      chunks.push(c);
    });
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}

// يفرّغ بيانات التجربة قبل الاستيراد. الإعدادات (الاسم، الشعار، قواعد التسعير) تبقى.
// سندات الصندوق وإغلاقات الوردية تبقى: ليست من بيانات Smart.
const WIPE = ['account_openings', 'document_payments', 'document_lines', 'documents', 'lots', 'item_alternatives', 'item_barcodes', 'items', 'scientific_names', 'suppliers', 'categories', 'shelves'];

export function registerImport(router, db) {
  // ?apply=1 ينفّذ، وبدونه معاينة فقط. ?replace=1 يحذف البيانات الحالية أولاً.
  router.post('/api/import/smart-dump', async ({ req, query }) => {
    const buffer = await readRaw(req);
    if (buffer.length < 1000) throw bad('اختر ملف النسخة الاحتياطية (.dmp) من مجلد Backup في Smart Pharmacy.');
    let prepared;
    try {
      prepared = prepareSmartDump(buffer);
    } catch (err) {
      throw bad(`تعذرت قراءة الملف: ${err.message}`);
    }
    const current = {
      items: db.prepare('SELECT COUNT(*) AS n FROM items').get().n,
      documents: db.prepare('SELECT COUNT(*) AS n FROM documents').get().n,
    };
    if (query.get('apply') !== '1') return { applied: false, summary: prepared.summary, current };
    if ((current.items || current.documents) && query.get('replace') !== '1') {
      throw bad('في البرنامج مواد أو مستندات. اختر «استبدال البيانات الحالية» لحذفها ثم الاستيراد.');
    }
    try {
      // الملف قُرئ وتُحقق منه قبل الحذف. الاستيراد نفسه معاملة واحدة.
      if (current.items || current.documents) {
        tx(db, () => {
          // ما يشير إلى المستندات والموردين يُفك أولاً: سجل الفوترة ونقاط الفواتير تُحذف، وسندات الصندوق والشيكات تحتفظ باسم المورد.
          db.prepare('DELETE FROM einv_log').run();
          db.prepare('DELETE FROM loyalty_moves WHERE document_id IS NOT NULL').run();
          for (const t of ['cash_vouchers', 'cheques']) {
            db.prepare(`UPDATE ${t} SET party_name = COALESCE(party_name, (SELECT name FROM suppliers WHERE suppliers.id = ${t}.supplier_id)) WHERE supplier_id IS NOT NULL`).run();
            db.prepare(`UPDATE ${t} SET supplier_id = NULL WHERE supplier_id IS NOT NULL`).run();
          }
          for (const t of WIPE) db.prepare(`DELETE FROM ${t}`).run();
          db.prepare("DELETE FROM settings WHERE key LIKE 'seq_%' AND key <> 'seq_einv'").run();
        });
      }
      applySmartDump(db, prepared);
      // سندات الصندوق والشيكات تُعاد إلى موردها بالاسم بعد إعادة الاستيراد.
      for (const t of ['cash_vouchers', 'cheques']) {
        db.prepare(`UPDATE ${t} SET supplier_id = (SELECT id FROM suppliers WHERE suppliers.name = ${t}.party_name) WHERE supplier_id IS NULL AND party_name IS NOT NULL AND EXISTS (SELECT 1 FROM suppliers WHERE suppliers.name = ${t}.party_name)`).run();
      }
      let parties = 0;
      try { parties = tx(db, () => importSmartParties(db, prepared.party_accounts || [], prepared.party_details || [])); } catch { /* جدول الحسابات غير مُنشأ بعد */ }
      prepared.summary.parties = parties;
      // شركات التأمين وربط فواتيرها.
      prepared.summary.insurers = tx(db, () => importSmartInsurers(db, prepared.party_accounts || []));
      audit(db, { entity: 'import', action: 'smart-dump', after: { items: prepared.summary.items, replaced: current } });
    } catch (err) {
      if (err instanceof HttpError) throw err;
      throw bad(`لم يتم الاستيراد: ${err.message}`);
    }
    return { applied: true, summary: prepared.summary, current };
  });

  // قراءة أرصدة الموردين والعملاء فقط من نسخة Smart (لقاعدة سبق نقل بياناتها). ?apply=1 يحفظها أرصدة افتتاحية.
  router.post('/api/import/smart-balances', async ({ req, query }) => {
    const buffer = await readRaw(req);
    if (buffer.length < 1000) throw bad('اختر ملف النسخة الاحتياطية (.dmp) من مجلد Backup في Smart Pharmacy.');
    let balances;
    try {
      balances = prepareSmartBalances(buffer);
    } catch (err) {
      throw bad(`تعذرت قراءة الملف: ${err.message}`);
    }
    if (query.get('apply') !== '1') return { applied: false, ...balances };
    const done = tx(db, () => {
      const r = applySmartBalances(db, balances);
      audit(db, { entity: 'import', action: 'smart-balances', after: { ...r, as_of: balances.as_of } });
      return r;
    });
    return { applied: true, ...balances, ...done };
  });

  // نسخة احتياطية كاملة من قاعدة البيانات، تُنزَّل ملفاً واحداً. تحتوي كل البيانات ومفاتيح الربط، فتُحفظ في مكان آمن.
  router.get('/api/backup', ({ res }) => {
    if (db.dialect === 'postgres') {
      throw new HttpError(410, 'القاعدة الآن PostgreSQL دائمة. لإدارة الاسترجاع والنسخ اليومية افتح Database ← Production ← Settings في Replit.');
    }
    const file = join(tmpdir(), `pharmacy-backup-${randomBytes(6).toString('hex')}.db`);
    db.exec(`VACUUM INTO '${file}'`);
    // النسخة لا تحمل جلسات الدخول المفتوحة، فمن يحصل عليها لا يدخل بها.
    const copy = new DatabaseSync(file);
    try { copy.exec('PRAGMA secure_delete = ON; DELETE FROM sessions; VACUUM'); } finally { copy.close(); }
    const data = readFileSync(file);
    unlinkSync(file);
    audit(db, { entity: 'backup', action: 'download', after: { bytes: data.length } });
    const stamp = new Date().toISOString().slice(0, 16).replace(/[:T]/g, '-');
    res.writeHead(200, { 'Content-Type': 'application/octet-stream', 'Content-Disposition': `attachment; filename="pharmacy-${stamp}.db"`, 'Content-Length': data.length, 'Cache-Control': 'no-store' });
    res.end(data);
  });
}
