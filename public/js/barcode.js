// رسم الباركود بلا مكتبات: EAN-13 للباركودات العالمية الصحيحة، وInterleaved 2 of 5 للأكواد الرقمية الأخرى (مثل الكود الداخلي).
const L = ['0001101', '0011001', '0010011', '0111101', '0100011', '0110001', '0101111', '0111011', '0110111', '0001011'];
const G = ['0100111', '0110011', '0011011', '0100001', '0011101', '0111001', '0000101', '0010001', '0001001', '0010111'];
const R = ['1110010', '1100110', '1101100', '1000010', '1011100', '1001110', '1010000', '1000100', '1001000', '1110100'];
const PARITY = ['LLLLLL', 'LLGLGG', 'LLGGLG', 'LLGGGL', 'LGLLGG', 'LGGLLG', 'LGGGLL', 'LGLGLG', 'LGLGGL', 'LGGLGL'];
const ITF = ['nnwwn', 'wnnnw', 'nwnnw', 'wwnnn', 'nnwnw', 'wnwnn', 'nwwnn', 'nnnww', 'wnnwn', 'nwnwn'];

export function ean13Valid(code) {
  if (!/^\d{13}$/.test(code)) return false;
  const sum = [...code.slice(0, 12)].reduce((s, d, i) => s + Number(d) * (i % 2 ? 3 : 1), 0);
  return (10 - (sum % 10)) % 10 === Number(code[12]);
}

// سلسلة وحدات: 1 = خط، 0 = فراغ.
export function ean13Modules(code) {
  const parity = PARITY[Number(code[0])];
  let out = '101';
  for (let i = 1; i <= 6; i++) out += (parity[i - 1] === 'L' ? L : G)[Number(code[i])];
  out += '01010';
  for (let i = 7; i <= 12; i++) out += R[Number(code[i])];
  return `${out}101`;
}

export function itfModules(digits) {
  const d = digits.length % 2 ? `0${digits}` : digits;
  const run = (bar, wide) => (bar ? '1' : '0').repeat(wide ? 3 : 1);
  let out = '1010'; // البداية: خط رفيع، فراغ رفيع، خط رفيع، فراغ رفيع
  for (let i = 0; i < d.length; i += 2) {
    const bars = ITF[Number(d[i])];
    const spaces = ITF[Number(d[i + 1])];
    for (let k = 0; k < 5; k++) out += run(true, bars[k] === 'w') + run(false, spaces[k] === 'w');
  }
  return `${out}11101`; // النهاية: خط عريض، فراغ رفيع، خط رفيع
}

// يعيد SVG للباركود، أو null إن لم يكن الكود رقمياً.
export function barcodeSvg(code, { height = 40 } = {}) {
  const text = String(code || '').trim();
  if (!/^\d{2,24}$/.test(text)) return null;
  const modules = ean13Valid(text) ? ean13Modules(text) : itfModules(text);
  const quiet = 10;
  const ns = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(ns, 'svg');
  svg.setAttribute('viewBox', `0 0 ${modules.length + quiet * 2} ${height}`);
  svg.setAttribute('preserveAspectRatio', 'none');
  svg.setAttribute('class', 'barcode');
  let d = '';
  for (let i = 0; i < modules.length; i++) {
    if (modules[i] !== '1') continue;
    let j = i;
    while (modules[j + 1] === '1') j++;
    d += `M${quiet + i} 0h${j - i + 1}v${height}h-${j - i + 1}z`;
    i = j;
  }
  const path = document.createElementNS(ns, 'path');
  path.setAttribute('d', d);
  path.setAttribute('fill', '#000');
  svg.append(path);
  return svg;
}
