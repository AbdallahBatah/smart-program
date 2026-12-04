// دعم العمل بلا اتصال: كتالوج المواد ذات الرصيد ليُحفظ في المتصفح، وقائمة ملفات الواجهة ليخزنها عامل الخدمة.
import { readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { getSetting } from '../db.js';
import { loadItem } from './items.js';

export function registerOffline(router, db, publicDir) {
  // المواد التي لها رصيد مع تشغيلاتها، كما يعيدها /api/items/:id، ليبيع منها الصيدلاني بلا اتصال.
  router.get('/api/offline/catalog', () => {
    const ids = db.prepare('SELECT DISTINCT l.item_id AS id FROM lots l JOIN items i ON i.id = l.item_id WHERE l.qty_base > 0 AND i.is_active = 1').all();
    return {
      at: new Date().toISOString(),
      items: ids.map((r) => loadItem(db, r.id)),
      lookups: {
        taxes: db.prepare('SELECT * FROM tax_rates ORDER BY rate_pct').all(), categories: [], shelves: [], scientific_names: [],
        suppliers: db.prepare('SELECT * FROM suppliers ORDER BY name').all(),
        settings: {
          pharmacy_name: getSetting(db, 'pharmacy_name', ''), pharmacy_logo: getSetting(db, 'pharmacy_logo', ''), pharmacy_phone: getSetting(db, 'pharmacy_phone', ''),
          pharmacy_address: getSetting(db, 'pharmacy_address', ''), price_round_fils: Number(getSetting(db, 'price_round_fils', '10')),
        },
      },
    };
  });

  // ملفات الواجهة الثابتة (بلا بيانات): يخزنها عامل الخدمة ليفتح البرنامج بلا اتصال.
  router.get('/api/offline/files', () => {
    const out = ['/'];
    const walk = (dir, prefix) => {
      for (const name of readdirSync(dir)) {
        const full = join(dir, name);
        if (statSync(full).isDirectory()) walk(full, `${prefix}/${name}`);
        else if (/\.(html|css|js|webmanifest|svg|png)$/.test(name) && name !== 'sw.js') out.push(`${prefix}/${name}`);
      }
    };
    walk(publicDir, '');
    return out;
  });
}
