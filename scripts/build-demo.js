// يبني نسخة تجريبية في صفحة واحدة بلا خادم: node scripts/build-demo.js [مسار الإخراج]
// الواجهة نفسها، مع استبدال الاتصال بالخادم ببيانات تجريبية في المتصفح.
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const out = process.argv[2] || join(root, 'dist', 'demo.html');
const read = (p) => readFileSync(join(root, p), 'utf8');

// ترتيب الملفات حسب الاعتماد. تُحذف جمل import وكلمة export لأن الكل يصبح ملفاً واحداً.
const modules = [
  'public/js/pricing.js', 'public/js/ui.js', 'scripts/demo-api.js',
  'public/js/pages/item-card.js', 'public/js/pages/items.js', 'public/js/pages/definitions.js', 'public/js/app.js',
];
const script = modules
  .map((p) => read(p).replace(/^import [^;]+;\n/gm, '').replace(/^export /gm, ''))
  .join('\n');
if (/^\s*import\s/m.test(script)) throw new Error('بقيت جملة import بعد الدمج');

const banner = `
  <div class="demo-bar">نسخة تجريبية للمعاينة. ما تدخله يُحفظ في متصفحك فقط ولا يصل إلى البرنامج الفعلي.
    <button class="btn small" id="demo-reset" type="button">إعادة البيانات الأصلية</button></div>`;
const bannerCss = `
.demo-bar { background: var(--amber-soft); color: var(--amber); border-bottom: 1px solid #ecd9a8; padding: 6px 16px;
  display: flex; align-items: center; gap: 12px; justify-content: center; font-size: 13px; }
.side { top: 0; }`;
const bannerJs = `
document.getElementById('demo-reset').addEventListener('click', async () => {
  const ok = await confirmDialog({ title: 'إعادة البيانات الأصلية', message: 'ستُحذف كل تعديلاتك في النسخة التجريبية.', confirmLabel: 'إعادة البيانات', danger: true });
  if (!ok) return;
  await resetDemo();
  await refreshLookups();
  showPharmacyName();
  render();
});`;

const html = read('public/index.html')
  .replace('<link rel="stylesheet" href="/css/app.css">', `<style>\n${read('public/css/app.css')}${bannerCss}\n</style>`)
  .replace('<div class="shell">', `${banner}\n  <div class="shell">`)
  .replace('<script type="module" src="/js/app.js"></script>', `<script type="module">\n${script}\n${bannerJs}\n</script>`)
  .replace('<title>نظام الصيدلية</title>', '<title>نظام الصيدلية: نسخة تجريبية</title>');

mkdirSync(dirname(out), { recursive: true });
writeFileSync(out, html);
console.log(`كُتبت النسخة التجريبية: ${out} (${Math.round(html.length / 1024)} KB)`);
