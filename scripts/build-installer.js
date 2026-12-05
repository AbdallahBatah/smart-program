// يبني ملف التثبيت لجهاز الصيدلية: ملف واحد (Pharmacy-Setup.cmd) يحمل البرنامج داخله.
//   node scripts/build-installer.js [dist/Pharmacy-Setup.cmd]
// الملف لا يحتوي أي بيانات ولا مفاتيح: الكود فقط. قاعدة البيانات تُنشأ على الجهاز عند أول تشغيل.
import { readFileSync, readdirSync, statSync, writeFileSync, mkdirSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { deflateRawSync, crc32 } from 'node:zlib';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const out = process.argv[2] || join(root, 'dist', 'Pharmacy-Setup.cmd');
const INCLUDE = ['server', 'public', 'windows', 'scripts/set-sync.js', 'package.json', 'README.md'];
const SKIP = /(^|[\\/])(node_modules|\.git|data)([\\/]|$)|\.(db|dmp|xlsx?|log|env)$/i;

function walk(path, list = []) {
  if (SKIP.test(path)) return list;
  if (statSync(path).isDirectory()) for (const name of readdirSync(path).sort()) walk(join(path, name), list);
  else list.push(path);
  return list;
}
const files = INCLUDE.flatMap((p) => walk(join(root, p)));

// ملف zip بسيط (deflate) يفتحه Expand-Archive في Windows.
function zip(entries) {
  const parts = [];
  const central = [];
  let offset = 0;
  for (const { name, data } of entries) {
    const nameBuf = Buffer.from(name, 'utf8');
    const body = deflateRawSync(data, { level: 9 });
    const crc = crc32(data);
    const head = Buffer.alloc(30);
    head.writeUInt32LE(0x04034b50, 0); head.writeUInt16LE(20, 4); head.writeUInt16LE(0x0800, 6); head.writeUInt16LE(8, 8);
    head.writeUInt16LE(0, 10); head.writeUInt16LE(0x21, 12); head.writeUInt32LE(crc, 14); head.writeUInt32LE(body.length, 18); head.writeUInt32LE(data.length, 22);
    head.writeUInt16LE(nameBuf.length, 26); head.writeUInt16LE(0, 28);
    parts.push(head, nameBuf, body);
    const c = Buffer.alloc(46);
    c.writeUInt32LE(0x02014b50, 0); c.writeUInt16LE(20, 4); c.writeUInt16LE(20, 6); c.writeUInt16LE(0x0800, 8); c.writeUInt16LE(8, 10);
    c.writeUInt16LE(0, 12); c.writeUInt16LE(0x21, 14); c.writeUInt32LE(crc, 16); c.writeUInt32LE(body.length, 20); c.writeUInt32LE(data.length, 24);
    c.writeUInt16LE(nameBuf.length, 28); c.writeUInt32LE(0, 30); c.writeUInt32LE(0, 34); c.writeUInt32LE(0, 38); c.writeUInt32LE(offset, 42);
    central.push(c, nameBuf);
    offset += 30 + nameBuf.length + body.length;
  }
  const dir = Buffer.concat(central);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(entries.length, 8); end.writeUInt16LE(entries.length, 10); end.writeUInt32LE(dir.length, 12); end.writeUInt32LE(offset, 16);
  return Buffer.concat([...parts, dir, end]);
}
const built = new Date().toISOString().slice(0, 10);
const pkgVersion = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')).version;
const version = `${pkgVersion} (${built})`;
const archive = zip([...files.map((f) => ({ name: relative(root, f).split('\\').join('/'), data: readFileSync(f) })),
  { name: 'version.json', data: Buffer.from(JSON.stringify({ version, built })) }]);
const ps = readFileSync(join(root, 'windows', 'setup.ps1'), 'utf8').replace('__VERSION__', version);
// ملف cmd يشغّل الجزء المكتوب بـ PowerShell من داخله، وبعده البرنامج مضغوطاً.
const cmd = [
  '@echo off',
  `title Pharmacy Setup ${version}`,
  'echo.',
  `echo   Pharmacy program setup (${version}). Please wait...`,
  'echo.',
  'set "PHARMACY_SETUP_FILE=%~f0"',
  'powershell -NoProfile -ExecutionPolicy Bypass -Command "$s=[IO.File]::ReadAllText($env:PHARMACY_SETUP_FILE); $a=$s.IndexOf(\'#SETUP\'+\'-BEGIN#\'); $b=$s.IndexOf(\'#SETUP\'+\'-END#\'); Invoke-Expression $s.Substring($a+13, $b-$a-13)"',
  'if errorlevel 1 pause',
  'exit /b',
  '#SETUP-BEGIN#',
  ps,
  '#SETUP-END#',
  '#PROGRAM-ZIP#',
  archive.toString('base64').replace(/(.{120})/g, '$1\r\n'),
  '',
].join('\r\n');
mkdirSync(dirname(out), { recursive: true });
// بلا BOM: يفسد السطر الأول في cmd. PowerShell يقرأ الملف UTF-8 فتظهر النصوص العربية في النوافذ صحيحة.
writeFileSync(out, cmd, 'utf8');
console.log(`Installer written: ${out} (${(cmd.length / 1024 / 1024).toFixed(2)} MB, ${files.length} files)`);
