// يبني نسخة تجريبية في صفحة واحدة بلا خادم: node scripts/build-demo.js [مسار الإخراج]
// الواجهة نفسها، مع استبدال الاتصال بالخادم ببيانات تجريبية في المتصفح (scripts/demo-api.js).
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { dirname, join, posix } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const out = process.argv[2] || join(root, 'dist', 'demo.html');
const read = (p) => readFileSync(join(root, p), 'utf8');

// الملفات بترتيب الاعتماد. كل ملف يُغلَّف في نطاقه الخاص حتى لا تتصادم الأسماء،
// وتُحوَّل جمل import و export إلى قراءة وكتابة في سجل واحد للوحدات.
// [المسار الفعلي، المسار الذي تستورده به بقية الملفات]
const modules = [
  ['public/js/pricing.js'], ['public/js/docs-calc.js'], ['public/js/ui.js'], ['public/js/gs1.js'], ['public/js/offline.js'],
  ['scripts/demo-api.js', 'public/js/api.js'], ['public/js/qr.js'], ['public/js/jofotara-ui.js'], ['public/js/print.js'], ['public/js/help.js'], ['public/js/edit-bus.js'], ['public/js/icons.js'], ['public/js/auth-ui.js'], ['public/js/ai-tools.js'], ['public/js/barcode.js'], ['public/js/labels.js'],
  ['public/js/item-picker.js'], ['public/js/stock-tools.js'], ['public/js/pages/documents.js'], ['public/js/pages/item-tools.js'], ['public/js/date-input.js'], ['public/js/chart.js'], ['public/js/commission-ui.js'], ['public/js/table-tools.js'], ['public/js/insights-ui.js'],
  ['public/js/pages/item-card.js'], ['public/js/pages/items.js'], ['public/js/pages/definitions.js'],
  ['public/js/pages/purchases.js'], ['public/js/pages/vouchers.js'], ['public/js/pages/sales.js'], ['public/js/pages/assistant.js'], ['public/js/pages/reports.js'], ['public/js/pages/stocktake.js'], ['public/js/pages/cash.js'], ['public/js/pages/accounts.js'], ['public/js/pages/insurance.js'], ['public/js/pages/accounting.js'], ['public/js/pages/einvoice.js'], ['public/js/app.js'],
];

// فحص الترتيب: كل ملف يجب أن يأتي بعد ما يستورده، وإلا تتعطل النسخة التجريبية عند التشغيل.
{
  const seen = new Set();
  for (const [file, alias = file] of modules) {
    for (const m of read(file).matchAll(/from\s+'(\.{1,2}\/[^']+)'/g)) {
      const base = file.split('/').slice(0, -1);
      for (const part of m[1].split('/')) { if (part === '..') base.pop(); else if (part !== '.') base.push(part); }
      const target = base.join('/');
      if (!seen.has(target)) throw new Error(`ترتيب الوحدات خاطئ: ${file} يستورد ${target} قبل تحميله`);
    }
    seen.add(alias);
  }
}

function wrap([file, alias = file]) {
  const names = [];
  const code = read(file)
    .replace(/^import \{([^}]*)\} from '([^']+)';\n/gm, (_, list, from) => {
      let key = posix.normalize(posix.join(posix.dirname(file), from));
      if (key === 'public/js/api.js' || key.endsWith('/api.js')) key = 'public/js/api.js';
      return `const {${list}} = __m[${JSON.stringify(key)}];\n`;
    })
    .replace(/^export (async function|function|const|let|class) ([A-Za-z_$][\w$]*)/gm, (_, kind, name) => {
      names.push(name);
      return `${kind} ${name}`;
    });
  if (/^\s*(import|export)\s/m.test(code)) throw new Error(`بقيت جملة import أو export في ${file}`);
  return `__m[${JSON.stringify(alias)}] = await (async () => {\n${code}\nreturn { ${names.join(', ')} };\n})();`;
}

const script = `window.__DEMO__ = true;\nconst __m = {};\n${modules.map(wrap).join('\n')}`;

const banner = `
  <div class="demo-bar">نسخة تجريبية للمعاينة. ما تدخله يُحفظ في متصفحك فقط ولا يصل إلى البرنامج الفعلي.
    <button class="btn small" id="demo-reset" type="button">إعادة البيانات الأصلية</button></div>`;
const bannerCss = `
.demo-bar { background: var(--amber-soft); color: var(--amber); border-bottom: 1px solid #ecd9a8; padding: 6px 16px;
  display: flex; align-items: center; gap: 12px; justify-content: center; font-size: 13px; }`;
const bannerJs = `
document.getElementById('demo-reset').addEventListener('click', async () => {
  const ok = await __m['public/js/ui.js'].confirmDialog({ title: 'إعادة البيانات الأصلية', message: 'ستُحذف كل تعديلاتك وفواتيرك في النسخة التجريبية.', confirmLabel: 'إعادة البيانات', danger: true });
  if (!ok) return;
  await __m['public/js/api.js'].resetDemo();
  location.reload();
});`;

const html = read('public/index.html')
  .replace('<link rel="stylesheet" href="/css/app.css">', `<style>\n${read('public/css/app.css')}${bannerCss}\n</style>`)
  .replace('<div class="shell">', `${banner}\n  <div class="shell">`)
  .replace('  <link rel="manifest" href="/manifest.webmanifest">\n', '').replace('  <link rel="apple-touch-icon" href="/icon-180.png">\n', '')
  .replace('<script type="module" src="/js/app.js"></script>', `<script type="module">\n${script}\n${bannerJs}\n</script>`)
  .replace('<title>نظام الصيدلية</title>', '<title>نظام الصيدلية: نسخة تجريبية</title>');

mkdirSync(dirname(out), { recursive: true });
writeFileSync(out, html);
console.log(`كُتبت النسخة التجريبية: ${out} (${Math.round(html.length / 1024)} KB)`);
