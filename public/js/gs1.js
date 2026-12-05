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

// أرقام عربية-هندية (٠١٢) قد يرسلها القارئ مع لوحة مفاتيح عربية.
const latinDigits = (s) => s.replace(/[٠-٩]/g, (d) => String(d.charCodeAt(0) - 0x0660)).replace(/[۰-۹]/g, (d) => String(d.charCodeAt(0) - 0x06f0));
const aiAt = (s, i) => [s.slice(i, i + 2), s.slice(i, i + 3), s.slice(i, i + 4)].find((a) => FIXED[a] || VARIABLE[a]);

export function parseGs1(raw) {
  let s = latinDigits(String(raw ?? '')).trim();
  if (!s) return null;
  // معرّف نوع الرمز الذي تضيفه بعض القارئات، وأشكال فاصل الحقول.
  s = s.replace(/^\](d2|C1|Q3|e0)/i, '').replace(/<GS>|\\x1d|\\u001d|\^\]|␝|↔/gi, GS);
  const out = { raw: String(raw).trim() };
  // الشكل المقروء: (01)...(17)...(10)...
  if (/^\(\d{2,4}\)/.test(s)) {
    for (const m of s.matchAll(/\((\d{2,4})\)([^(]*)/g)) assign(out, m[1], m[2].replace(new RegExp(GS, 'g'), '').trim());
    return finish(out);
  }
  s = s.replace(new RegExp(`^${GS}+`), '');
  if (!/^\d{2}/.test(s) || !aiAt(s, 0) || !/0[12]\d{14}/.test(s)) return null;
  if (s.includes(GS)) return finish(withSeparators(s, out));
  // بلا فواصل بين الحقول (قارئات كثيرة تحذفها): تُجرَّب أطوال الحقول المتغيرة ويؤخذ التقسيم الذي يفسّر الرمز كله.
  const best = solve(s, 0, new Set(), 0);
  if (!best) return null;
  for (const [ai, value] of best.fields) assign(out, ai, value);
  if (best.guessed) out.batch_guess = true;
  return finish(out);
}

function withSeparators(s, out) {
  let i = 0;
  let guard = 0;
  while (i < s.length && guard++ < 30) {
    if (s[i] === GS) { i++; continue; }
    const ai = aiAt(s, i);
    if (!ai) break;
    i += ai.length;
    if (FIXED[ai]) { assign(out, ai, s.slice(i, i + FIXED[ai])); i += FIXED[ai]; continue; }
    let end = s.indexOf(GS, i);
    if (end === -1) end = s.length;
    assign(out, ai, s.slice(i, end));
    i = end;
  }
  return out;
}

const DATE_AI = new Set(['11', '12', '13', '15', '16', '17']);
const CORE = ['01', '10', '11', '15', '17', '21'];
// تاريخ معقول لعبوة دواء: من 10 سنوات مضت إلى 20 سنة قادمة.
function plausibleDate(v) {
  const d = toDate(v);
  if (!d) return false;
  const year = Number(d.slice(0, 4));
  const now = new Date().getFullYear();
  return year >= now - 10 && year <= now + 20;
}

// يبحث عن أفضل تقسيم للنص من الموضع i: كل حقل مرة واحدة، والتواريخ صحيحة، والنص يُستهلك كله.
function solve(s, i, seen, depth) {
  if (i === s.length) return { fields: [], score: 0, guessed: false };
  if (depth > 12) return null;
  // بلا فواصل يُكتفى بالحقول الشائعة على عبوات الأدوية، حتى لا تُقطَّع التشغيلة أو التسلسلي خطأً.
  const ai = CORE.find((a) => s.startsWith(a, i));
  // ذيل غير مفهوم (حقل غير شائع): يُقبل ما فُهم قبله بدرجة أقل، فلا تضيع المادة وتاريخها.
  const tail = { fields: [], score: -8, guessed: true };
  if (!ai || seen.has(ai)) return seen.has('01') ? tail : null;
  const start = i + ai.length;
  const next = new Set(seen).add(ai);
  if (FIXED[ai]) {
    const value = s.slice(start, start + FIXED[ai]);
    if (value.length < FIXED[ai] || !/^\d+$/.test(value)) return seen.has('01') ? tail : null;
    if (DATE_AI.has(ai) && !plausibleDate(value)) return seen.has('01') ? tail : null;
    const rest = solve(s, start + FIXED[ai], next, depth + 1);
    return rest ? { fields: [[ai, value], ...rest.fields], score: rest.score + 10 + (ai === '17' ? 5 : 0), guessed: rest.guessed } : (seen.has('01') ? tail : null);
  }
  // حقل متغير الطول: الأطول أولاً عند التساوي (أقل تخميناً)، ويُفضَّل التقسيم الذي يُخرج حقولاً أكثر.
  let best = null;
  const max = Math.min(VARIABLE[ai], s.length - start);
  const min = ai === '21' ? 6 : 2;
  for (let len = max; len >= Math.min(min, max); len--) {
    const rest = solve(s, start + len, next, depth + 1);
    if (!rest) continue;
    const candidate = { fields: [[ai, s.slice(start, start + len)], ...rest.fields], score: rest.score + 10, guessed: rest.guessed || start + len < s.length };
    if (!best || candidate.score > best.score) best = candidate;
  }
  return best || (seen.has('01') ? tail : null);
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
