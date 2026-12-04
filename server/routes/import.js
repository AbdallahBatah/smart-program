// استيراد بيانات Smart Pharmacy من داخل البرنامج: يُرفع ملف النسخة الاحتياطية (.dmp) من المتصفح مباشرة إلى الخادم.
// الملف لا يُحفظ على القرص ولا يُرفع إلى GitHub. كلمات المرور ومفتاح الفوترة داخله لا تُنقل.
import { bad, HttpError } from '../http.js';
import { tx, audit } from '../db.js';
import { prepareSmartDump, applySmartDump } from '../import/smart-dump.js';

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
const WIPE = ['document_payments', 'document_lines', 'documents', 'lots', 'item_alternatives', 'item_barcodes', 'items', 'scientific_names', 'suppliers', 'categories', 'shelves'];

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
          for (const t of WIPE) db.prepare(`DELETE FROM ${t}`).run();
          db.prepare("DELETE FROM settings WHERE key LIKE 'seq_%' AND key <> 'seq_einv'").run();
        });
      }
      applySmartDump(db, prepared);
      audit(db, { entity: 'import', action: 'smart-dump', after: { items: prepared.summary.items, replaced: current } });
    } catch (err) {
      if (err instanceof HttpError) throw err;
      throw bad(`لم يتم الاستيراد: ${err.message}`);
    }
    return { applied: true, summary: prepared.summary, current };
  });
}
