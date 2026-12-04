// يكتب إعدادات المزامنة في قاعدة الجهاز المحلية. يستعمله ملف التثبيت:
//   node scripts/set-sync.js https://اسم-التطبيق.replit.app مفتاح-المزامنة [الدقائق]
import { openDb, setSetting } from '../server/db.js';

const [url = '', key = '', minutes = '10'] = process.argv.slice(2);
const clean = url.trim().replace(/\/+$/, '');
if (!/^https?:\/\/[^\s/]+/.test(clean)) { console.error('The server address must start with https://'); process.exit(1); }
if (key.length < 16) { console.error('The sync key must be at least 16 characters.'); process.exit(1); }
const db = openDb();
setSetting(db, 'sync_url', clean);
setSetting(db, 'sync_key', key);
setSetting(db, 'sync_minutes', String(Math.min(1440, Math.max(1, Math.round(Number(minutes) || 10)))));
db.close?.();
console.log('Sync settings saved.');
