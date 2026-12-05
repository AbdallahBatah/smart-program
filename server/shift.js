// يوم العمل والورديات: اليوم يبدأ 7 صباحاً وينتهي 7 صباح اليوم التالي بتوقيت الصيدلية.
// الوردية الصباحية 7 ص - 4 م، والمسائية 4 م - 1 بعد منتصف الليل (وما بعدها حتى 7 ص يُحسب مسائياً لليوم نفسه).
// كل مستخدم يرى مبيعاته هو في يوم العمل الحالي، وتُصفَّر في اليوم التالي. المدير ومن له «كل الورديات» يرون الجميع.
import { currentUser } from './context.js';

export const DAY_START_HOUR = 7;
export const EVENING_START_HOUR = 16;
const pad = (n) => String(n).padStart(2, '0');
const stamp = (d) => `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())} ${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}:${pad(d.getUTCSeconds())}`;

// توقيت الصيدلية ثابت (الأردن +3) أينما عمل الخادم. التواريخ المخزنة created_at بتوقيت UTC.
export function tzMinutes(db) {
  try { const v = Number(db.prepare("SELECT value FROM settings WHERE key = 'tz_offset_minutes'").get()?.value); return Number.isFinite(v) && v ? v : 180; } catch { return 180; }
}

// يوم العمل الحالي: تاريخه، وحدوده بتوقيت UTC للمقارنة مع created_at، والوردية الجارية.
export function businessDay(db, nowMs = Date.now()) {
  const tz = tzMinutes(db) * 60000;
  const local = new Date(nowMs + tz - DAY_START_HOUR * 3600000);
  const date = `${local.getUTCFullYear()}-${pad(local.getUTCMonth() + 1)}-${pad(local.getUTCDate())}`;
  const startMs = Date.UTC(local.getUTCFullYear(), local.getUTCMonth(), local.getUTCDate(), DAY_START_HOUR) - tz;
  const hour = new Date(nowMs + tz).getUTCHours();
  return { date, from: stamp(new Date(startMs)), to: stamp(new Date(startMs + 24 * 3600000)), shift: hour >= DAY_START_HOUR && hour < EVENING_START_HOUR ? 'morning' : 'evening' };
}

// يوم العمل والوردية لفاتورة: الجديدة من وقت إنشائها، وفاتورة الأرشيف من تاريخها ووقتها في Smart (مثل «06:51:20 م»).
export function shiftOfDoc(db, d) {
  let localMs;
  if (d.legacy) {
    const m = /^(\d{1,2}):(\d{2})/.exec(d.doc_time || '');
    if (!m) return { date: d.doc_date, shift: null };
    let hour = Number(m[1]) % 12;
    if (/م|PM/i.test(d.doc_time)) hour += 12;
    localMs = Date.parse(`${d.doc_date}T00:00:00Z`) + hour * 3600000 + Number(m[2]) * 60000;
  } else {
    localMs = Date.parse(`${String(d.created_at).replace(' ', 'T')}Z`) + tzMinutes(db) * 60000;
  }
  if (!Number.isFinite(localMs)) return { date: d.doc_date, shift: null };
  const hour = new Date(localMs).getUTCHours();
  const day = new Date(localMs - DAY_START_HOUR * 3600000);
  return { date: `${day.getUTCFullYear()}-${pad(day.getUTCMonth() + 1)}-${pad(day.getUTCDate())}`, shift: hour >= DAY_START_HOUR && hour < EVENING_START_HOUR ? 'morning' : 'evening' };
}

// بداية ما يراه غير المدير: بداية يوم العمل الحالي (7 صباحاً).
export function shiftSince(db) {
  return businessDay(db).from;
}

// في وضع الإعداد (بلا مستخدمين) يرى الجميع كل شيء.
export const seesAllShifts = () => {
  const u = currentUser();
  return !u || u.role === 'admin' || u.permissions.includes('all_shifts');
};
// المدير وحده يرى مجموع كل المستخدمين في ملخص اليوم.
export const isAdminUser = () => { const u = currentUser(); return !u || u.role === 'admin'; };
