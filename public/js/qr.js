// مولّد رمز QR بلا مكتبات: نمط البايت، مستوى تصحيح L، الإصدارات 1 إلى 25 (حتى 1273 بايتاً).
// يُستخدم لرسم رمز الفوترة الوطنية الذي تعيده الدائرة، ولملصقات المواد.

// لكل إصدار: [رموز التصحيح لكل كتلة، كتل المجموعة 1، بيانات كل منها، كتل المجموعة 2، بيانات كل منها]
const EC_L = [null,
  [7, 1, 19, 0, 0], [10, 1, 34, 0, 0], [15, 1, 55, 0, 0], [20, 1, 80, 0, 0], [26, 1, 108, 0, 0],
  [18, 2, 68, 0, 0], [20, 2, 78, 0, 0], [24, 2, 97, 0, 0], [30, 2, 116, 0, 0], [18, 2, 68, 2, 69],
  [20, 4, 81, 0, 0], [24, 2, 92, 2, 93], [26, 4, 107, 0, 0], [30, 3, 115, 1, 116], [22, 5, 87, 1, 88],
  [24, 5, 98, 1, 99], [28, 1, 107, 5, 108], [30, 5, 120, 1, 121], [28, 3, 113, 4, 114], [28, 3, 107, 5, 108],
  [28, 4, 116, 4, 117], [28, 2, 111, 7, 112], [30, 4, 121, 5, 122], [30, 6, 117, 4, 118], [26, 8, 106, 4, 107],
];
const ALIGN = [null, [], [6, 18], [6, 22], [6, 26], [6, 30], [6, 34], [6, 22, 38], [6, 24, 42], [6, 26, 46], [6, 28, 50], [6, 30, 54], [6, 32, 58], [6, 34, 62],
  [6, 26, 46, 66], [6, 26, 48, 70], [6, 26, 50, 74], [6, 30, 54, 78], [6, 30, 56, 82], [6, 30, 58, 86], [6, 34, 62, 90],
  [6, 28, 50, 72, 94], [6, 26, 50, 74, 98], [6, 30, 54, 78, 102], [6, 28, 54, 80, 106], [6, 32, 58, 84, 110]];

// حقل غالوا GF(256) بكثير الحدود 0x11D.
const EXP = new Uint8Array(512);
const LOG = new Uint8Array(256);
for (let i = 0, x = 1; i < 255; i++) { EXP[i] = x; LOG[x] = i; x <<= 1; if (x & 256) x ^= 0x11d; }
for (let i = 255; i < 512; i++) EXP[i] = EXP[i - 255];
const mul = (a, b) => (a && b ? EXP[LOG[a] + LOG[b]] : 0);

function rsRemainder(data, ecLen) {
  let gen = [1];
  for (let i = 0; i < ecLen; i++) {
    const next = new Array(gen.length + 1).fill(0);
    for (let j = 0; j < gen.length; j++) { next[j] ^= gen[j]; next[j + 1] ^= mul(gen[j], EXP[i]); }
    gen = next;
  }
  const rem = new Array(ecLen).fill(0);
  for (const byte of data) {
    const factor = byte ^ rem.shift();
    rem.push(0);
    for (let j = 0; j < ecLen; j++) rem[j] ^= mul(gen[j + 1], factor);
  }
  return rem;
}

const capacity = (v) => { const [, b1, d1, b2, d2] = EC_L[v]; return b1 * d1 + b2 * d2; };

function bch(value, bits, poly, polyBits) {
  let rem = value << (polyBits - 1);
  for (let i = bits + polyBits - 2; i >= polyBits - 1; i--) if ((rem >> i) & 1) rem ^= poly << (i - polyBits + 1);
  return (value << (polyBits - 1)) | rem;
}

const MASKS = [
  (r, c) => (r + c) % 2 === 0, (r) => r % 2 === 0, (r, c) => c % 3 === 0, (r, c) => (r + c) % 3 === 0,
  (r, c) => (Math.floor(r / 2) + Math.floor(c / 3)) % 2 === 0, (r, c) => ((r * c) % 2) + ((r * c) % 3) === 0,
  (r, c) => (((r * c) % 2) + ((r * c) % 3)) % 2 === 0, (r, c) => (((r + c) % 2) + ((r * c) % 3)) % 2 === 0,
];

// عقوبة القناع: تتابعات طويلة بلون واحد ومربعات 2×2، حتى يُختار القناع الأسهل قراءة.
function penalty(m) {
  const n = m.length;
  let score = 0;
  for (let r = 0; r < n; r++) {
    let runR = 1, runC = 1;
    for (let c = 1; c < n; c++) {
      if (m[r][c] === m[r][c - 1]) { runR++; if (runR === 5) score += 3; else if (runR > 5) score++; } else runR = 1;
      if (m[c][r] === m[c - 1][r]) { runC++; if (runC === 5) score += 3; else if (runC > 5) score++; } else runC = 1;
      if (r > 0 && m[r][c] === m[r][c - 1] && m[r][c] === m[r - 1][c] && m[r][c] === m[r - 1][c - 1]) score += 3;
    }
  }
  return score;
}

// يعيد مصفوفة مربعة من القيم المنطقية (true = مربع أسود)، أو null إن كان النص أطول من السعة.
// forceMask للاختبار فقط؛ بدونه يُختار القناع الأقل عقوبة.
export function qrMatrix(text, forceMask = null) {
  if (forceMask === null) {
    let best = null;
    for (let k = 0; k < 8; k++) {
      const m = qrMatrix(text, k);
      if (!m) return null;
      const p = penalty(m);
      if (!best || p < best.p) best = { m, p };
    }
    return best.m;
  }
  const maskFn = MASKS[forceMask];
  const bytes = [...new TextEncoder().encode(String(text))];
  let version = 0;
  for (let v = 1; v <= 25; v++) {
    if (bytes.length <= capacity(v) - (v < 10 ? 2 : 3)) { version = v; break; }
  }
  if (!version) return null;
  const [ecLen, b1, d1, b2, d2] = EC_L[version];
  const dataLen = capacity(version);

  // تيار البتات: النمط 0100، عدد البايتات، البيانات، ثم الحشو.
  const bits = [];
  const put = (value, n) => { for (let i = n - 1; i >= 0; i--) bits.push((value >> i) & 1); };
  put(4, 4);
  put(bytes.length, version < 10 ? 8 : 16);
  for (const b of bytes) put(b, 8);
  put(0, Math.min(4, dataLen * 8 - bits.length));
  while (bits.length % 8) bits.push(0);
  const data = [];
  for (let i = 0; i < bits.length; i += 8) data.push(parseInt(bits.slice(i, i + 8).join(''), 2));
  for (let pad = 0xec; data.length < dataLen; pad ^= 0xec ^ 0x11) data.push(pad);

  // الكتل وتصحيحها ثم التشبيك.
  const blocks = [];
  let offset = 0;
  for (let i = 0; i < b1 + b2; i++) {
    const len = i < b1 ? d1 : d2;
    const d = data.slice(offset, offset + len);
    offset += len;
    blocks.push({ d, e: rsRemainder(d, ecLen) });
  }
  const stream = [];
  for (let i = 0; i < Math.max(d1, d2); i++) for (const b of blocks) if (i < b.d.length) stream.push(b.d[i]);
  for (let i = 0; i < ecLen; i++) for (const b of blocks) stream.push(b.e[i]);

  const size = version * 4 + 17;
  const m = Array.from({ length: size }, () => new Array(size).fill(false));
  const fixed = Array.from({ length: size }, () => new Array(size).fill(false));
  const set = (r, c, dark) => { m[r][c] = dark; fixed[r][c] = true; };

  // مربعات الزوايا مع الفواصل.
  for (const [r0, c0] of [[0, 0], [0, size - 7], [size - 7, 0]]) {
    for (let r = -1; r <= 7; r++) for (let c = -1; c <= 7; c++) {
      const rr = r0 + r, cc = c0 + c;
      if (rr < 0 || cc < 0 || rr >= size || cc >= size) continue;
      const ring = Math.max(Math.abs(r - 3), Math.abs(c - 3));
      set(rr, cc, ring <= 1 || ring === 3);
    }
  }
  // خطوط التوقيت.
  for (let i = 8; i < size - 8; i++) { set(6, i, i % 2 === 0); set(i, 6, i % 2 === 0); }
  // مربعات المحاذاة.
  const pos = ALIGN[version];
  for (const r0 of pos) for (const c0 of pos) {
    // تُتخطى الزوايا الثلاث التي فيها مربعات الزوايا فقط.
    const last = pos[pos.length - 1];
    if ((r0 === 6 && c0 === 6) || (r0 === 6 && c0 === last) || (r0 === last && c0 === 6)) continue;
    for (let r = -2; r <= 2; r++) for (let c = -2; c <= 2; c++) set(r0 + r, c0 + c, Math.max(Math.abs(r), Math.abs(c)) !== 1);
  }
  // حجز مواضع معلومات الصيغة والإصدار والمربع الداكن.
  for (let i = 0; i < 9; i++) { if (!fixed[8][i]) set(8, i, false); if (!fixed[i][8]) set(i, 8, false); }
  for (let i = 0; i < 8; i++) { set(8, size - 1 - i, false); set(size - 1 - i, 8, false); }
  set(size - 8, 8, true);
  if (version >= 7) {
    const info = bch(version, 6, 0x1f25, 13);
    for (let i = 0; i < 18; i++) {
      const dark = ((info >> i) & 1) === 1;
      const a = Math.floor(i / 3), b = size - 11 + (i % 3);
      set(a, b, dark);
      set(b, a, dark);
    }
  }

  // وضع البيانات بالتعرّج من أسفل اليمين مع القناع المختار.
  const streamBits = [];
  for (const byte of stream) for (let i = 7; i >= 0; i--) streamBits.push((byte >> i) & 1);
  let k = 0;
  let up = true;
  for (let col = size - 1; col > 0; col -= 2) {
    if (col === 6) col--;
    for (let i = 0; i < size; i++) {
      const row = up ? size - 1 - i : i;
      for (const c of [col, col - 1]) {
        if (fixed[row][c]) continue;
        const bit = k < streamBits.length ? streamBits[k] : 0;
        k++;
        m[row][c] = (bit === 1) !== maskFn(row, c);
      }
    }
    up = !up;
  }

  // معلومات الصيغة: مستوى L (01) ورقم القناع.
  const format = bch((1 << 3) | forceMask, 5, 0x537, 11) ^ 0x5412;
  const fbit = (i) => ((format >> i) & 1) === 1;
  for (let i = 0; i <= 5; i++) m[i][8] = fbit(i);
  m[7][8] = fbit(6); m[8][8] = fbit(7); m[8][7] = fbit(8);
  for (let i = 9; i < 15; i++) m[8][14 - i] = fbit(i);
  for (let i = 0; i < 8; i++) m[8][size - 1 - i] = fbit(i);
  for (let i = 8; i < 15; i++) m[size - 15 + i][8] = fbit(i);
  return m;
}

// يعيد عنصر SVG للرمز، أو null إن تعذر.
export function qrSvg(text) {
  const m = qrMatrix(text);
  if (!m) return null;
  const quiet = 4;
  const n = m.length + quiet * 2;
  let d = '';
  m.forEach((row, r) => row.forEach((dark, c) => { if (dark) d += `M${c + quiet} ${r + quiet}h1v1h-1z`; }));
  const ns = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(ns, 'svg');
  svg.setAttribute('viewBox', `0 0 ${n} ${n}`);
  svg.setAttribute('class', 'qr');
  svg.setAttribute('shape-rendering', 'crispEdges');
  const bg = document.createElementNS(ns, 'rect');
  bg.setAttribute('width', n); bg.setAttribute('height', n); bg.setAttribute('fill', '#fff');
  const path = document.createElementNS(ns, 'path');
  path.setAttribute('d', d);
  svg.append(bg, path);
  return svg;
}
