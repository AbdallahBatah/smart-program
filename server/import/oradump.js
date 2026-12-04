// قارئ نسخة Oracle الاحتياطية (ملف exp بامتداد .dmp) بلا مكتبات خارجية.
// بعد كل جملة INSERT: عدد الأعمدة، وصف كل عمود، ثم الصفوف. كل حقل مسبوق بطوله (0xFFFE = فارغ)،
// وينتهي الصف بـ 0x0000 والجدول بـ 0xFFFF. النصوص بترميز Windows-1256.

const text = new TextDecoder('windows-1256');

// رقم Oracle الداخلي: أُس بالأساس 100 ثم خانات.
export function decodeNumber(raw) {
  if (!raw.length || (raw.length === 1 && raw[0] === 0x80)) return 0;
  const head = raw[0];
  let exp;
  let digits;
  let sign = 1;
  if (head > 0x80) {
    exp = head - 0xc1;
    digits = Array.from(raw.subarray(1), (b) => b - 1);
  } else {
    exp = 0x3e - head;
    const body = raw[raw.length - 1] === 0x66 ? raw.subarray(1, raw.length - 1) : raw.subarray(1);
    digits = Array.from(body, (b) => 101 - b);
    sign = -1;
  }
  // يُبنى كنص عشري لتجنب أخطاء الكسور، ثم يُحوَّل إلى رقم.
  let int = '';
  let frac = '';
  digits.forEach((d, i) => {
    const pair = String(d).padStart(2, '0');
    if (exp - i >= 0) int += pair;
    else frac += pair;
  });
  for (let i = digits.length; i <= exp; i++) int += '00';
  if (exp < -1) frac = '00'.repeat(-exp - 1) + frac;
  return sign * Number(`${int || '0'}.${frac || '0'}`);
}

// تاريخ Oracle: سبعة بايتات (قرن، سنة، شهر، يوم، ساعة، دقيقة، ثانية).
export function decodeDate(raw) {
  if (raw.length !== 7) return null;
  const year = (raw[0] - 100) * 100 + (raw[1] - 100);
  const pad = (n) => String(n).padStart(2, '0');
  if (raw[2] < 1 || raw[2] > 12 || raw[3] < 1 || raw[3] > 31) return null;
  return `${String(year).padStart(4, '0')}-${pad(raw[2])}-${pad(raw[3])} ${pad(raw[4] - 1)}:${pad(raw[5] - 1)}:${pad(raw[6] - 1)}`;
}

// يقرأ الجداول المطلوبة فقط ويعيد لكل جدول صفوفه ككائنات. wanted = null لقراءة الكل.
export function readOracleDump(buffer, wanted = null) {
  if (buffer.indexOf('EXPORT:V') < 0 || buffer.indexOf('EXPORT:V') > 16) {
    throw new Error('الملف ليس نسخة احتياطية من Oracle (exp). تأكد أنه ملف .dmp من مجلد Backup.');
  }
  const tables = new Map();
  const marker = Buffer.from('INSERT INTO "');
  let at = buffer.indexOf(marker);
  while (at >= 0) {
    const lineEnd = buffer.indexOf(0x0a, at);
    const statement = buffer.toString('latin1', at, lineEnd);
    const m = /^INSERT INTO "([A-Z0-9_$#]+)" \(([^)]*)\) VALUES \(/.exec(statement);
    let pos = lineEnd + 1;
    if (m && (!wanted || wanted.includes(m[1]))) {
      const columns = m[2].split(',').map((c) => c.trim().replace(/"/g, ''));
      const count = buffer.readUInt16LE(pos);
      pos += 2;
      if (count === columns.length) {
        const types = [];
        for (let i = 0; i < count; i++) {
          const type = buffer.readUInt16LE(pos);
          pos += 4; // النوع والطول الأقصى
          if (type === 1 || type === 96) pos += 4; // الأنواع النصية تحمل رقم الترميز
          types.push(type);
        }
        pos += 4;
        const rows = [];
        while (buffer.readUInt16LE(pos) !== 0xffff) {
          const row = {};
          for (let i = 0; i < count; i++) {
            const length = buffer.readUInt16LE(pos);
            pos += 2;
            if (length === 0xfffe) {
              row[columns[i]] = null;
              continue;
            }
            const raw = buffer.subarray(pos, pos + length);
            pos += length;
            row[columns[i]] = types[i] === 2 ? decodeNumber(raw) : types[i] === 12 ? decodeDate(raw) : text.decode(raw);
          }
          if (buffer.readUInt16LE(pos) !== 0) throw new Error(`بنية الجدول ${m[1]} غير متوقعة عند الموضع ${pos}`);
          pos += 2;
          rows.push(row);
        }
        tables.set(m[1], rows);
      }
    }
    at = buffer.indexOf(marker, pos);
  }
  return tables;
}
