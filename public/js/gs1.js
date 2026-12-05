// قراءة رمز GS1 (DataMatrix أو QR على عبوات الأدوية): رقم المنتج GTIN وتاريخ الانتهاء ورقم التشغيلة والرقم التسلسلي.
// مثال: 01062911091204901729022810427V2177769258530986
//   (01) 06291109120490  (17) 290228  (10) 427V  (21) 77769258530986
// الملف بلا اعتماديات ويُستعمل في المتصفح والخادم معاً.

const FIXED = { '00': 18, '01': 14, '02': 14, '11': 6, '12': 6, '13': 6, '15': 6, '16': 6, '17': 6, '20': 2 };
const VARIABLE = { '10': 20, '21': 20, '22': 20, '240': 30, '241': 30, '30': 8, '37': 8, '710': 20, '711': 20, '712': 20, '713': 20, '714': 20 };
const GS = '\u001d';

function toDate(yymmdd) {
  if (!/^\d{6}$/.test(yymmdd)) return null;
  const year = 2000 + Number(yymmdd.slice(0, 2));
  const month = Number(yymmdd.slice(2, 4));
  let day = Number(yymmdd.slice(4, 6));
  if (month < 1 || month > 12 || day > 31) return null;
  // اليوم 00 في GS1 يعني آخر يوم في الشهر.
  if (day === 0) day = new Date(Date.UTC(year, month, 0)).getUTCDate();
  return `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
}

// الأكواد التي يُبحث بها عن المادة: GTIN كما هو، ثم بلا أصفاره الأولى (EAN-13 و UPC-12).
export function gtinCandidates(gtin) {
  const out = [gtin];
  let g = gtin;
  while (g.length > 8 && g.startsWith('0')) { g = g.slice(1); out.push(g); }
  return [...new Set(out)];
}

export function parseGs1(raw) {
  let s = String(raw ?? '').trim();
  if (!s) return null;
  // معرّف نوع الرمز الذي تضيفه بعض القارئات، وأشكال فاصل الحقول.
  s = s.replace(/^\](d2|C1|Q3|e0)/, '').replace(/<GS>|\\x1d|\\u001d|\^\]/gi, GS);
  const out = { raw: String(raw).trim() };
  // الشكل المقروء: (01)...(17)...(10)...
  if (/^\(\d{2,4}\)/.test(s)) {
    for (const m of s.matchAll(/\((\d{2,4})\)([^(]*)/g)) assign(out, m[1], m[2].replace(new RegExp(GS, 'g'), '').trim());
    return finish(out);
  }
  if (!/^(01|02)\d{14}/.test(s.replace(new RegExp(`^${GS}+`), ''))) return null;
  s = s.replace(new RegExp(`^${GS}+`), '');
  const hasSeparators = s.includes(GS);
  let i = 0;
  let guard = 0;
  while (i < s.length && guard++ < 20) {
    if (s[i] === GS) { i++; continue; }
    const ai = [s.slice(i, i + 2), s.slice(i, i + 3), s.slice(i, i + 4)].find((a) => FIXED[a] || VARIABLE[a]);
    if (!ai) break;
    i += ai.length;
    if (FIXED[ai]) { assign(out, ai, s.slice(i, i + FIXED[ai])); i += FIXED[ai]; continue; }
    let end = s.indexOf(GS, i);
    if (end === -1) end = s.length;
    let value = s.slice(i, Math.min(end, i + VARIABLE[ai]));
    // بلا فاصل بين الحقول (قارئات كثيرة تحذفه): التشغيلة تنتهي عادة عند بداية حقل تالٍ معروف.
    if (!hasSeparators && ai === '10') {
      const cut = splitBatch(value, out);
      if (cut) { value = value.slice(0, cut); out.batch_guess = true; }
    }
    assign(out, ai, value);
    i += value.length;
  }
  return finish(out);
}

// موضع نهاية التشغيلة حين لا فاصل: قبل (21) يليه رقم تسلسلي رقمي طويل، أو قبل (17)/(11) يليه تاريخ صحيح لم يُقرأ بعد.
function splitBatch(value, out) {
  for (let k = 2; k < value.length - 2; k++) {
    const ai = value.slice(k, k + 2);
    const rest = value.slice(k + 2);
    if (ai === '21' && /^\d{8,20}$/.test(rest)) return k;
    if ((ai === '17' && !out.expiry) || (ai === '11' && !out.produced)) { if (toDate(rest.slice(0, 6)) && rest.length >= 6) return k; }
  }
  return 0;
}

function assign(out, ai, value) {
  if (ai === '01' || ai === '02') out.gtin = value;
  else if (ai === '17') out.expiry = toDate(value);
  else if (ai === '15' && !out.expiry) out.expiry = toDate(value);
  else if (ai === '11') out.produced = toDate(value);
  else if (ai === '10') out.batch = value;
  else if (ai === '21') out.serial = value;
}

function finish(out) {
  if (!/^\d{14}$/.test(out.gtin || '')) return null;
  out.codes = gtinCandidates(out.gtin);
  return out;
}

// كود رقمي طويل لم يُعرف (قراءة ناقصة لرمز GS1 مثلاً): يُجرَّب أوله كباركود 13 أو 14 خانة.
export function looseCodes(raw) {
  const s = String(raw ?? '').trim();
  if (!/^\d{15,}$/.test(s)) return [];
  return [...new Set([s.slice(0, 13), ...gtinCandidates(s.slice(0, 14)), ...(s.startsWith('01') ? gtinCandidates(s.slice(2, 16)) : [])])];
}

// نص قصير يُعرض للصيدلاني بعد القراءة.
export function scanSummary(scan) {
  if (!scan) return '';
  const date = (d) => (d ? `${d.slice(8)}/${d.slice(5, 7)}/${d.slice(0, 4)}` : '');
  return [scan.expiry ? `الانتهاء ${date(scan.expiry)}` : '', scan.batch ? `التشغيلة ${scan.batch}` : '', scan.serial ? `التسلسلي ${scan.serial}` : '', scan.produced ? `الإنتاج ${date(scan.produced)}` : ''].filter(Boolean).join(' · ');
}
