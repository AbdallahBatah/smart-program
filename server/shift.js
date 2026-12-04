// الوردية الحالية تبدأ من آخر إغلاق صندوق. من لا يملك صلاحية «كل الورديات» يرى مبيعات ورديته فقط.
import { currentUser } from './context.js';

export function shiftSince(db) {
  const last = db.prepare('SELECT closed_at FROM shift_closes ORDER BY id DESC LIMIT 1').get();
  if (last) return last.closed_at;
  // لم تُغلق أي وردية بعد: آخر 24 ساعة.
  return new Date(Date.now() - 24 * 3600 * 1000).toISOString().slice(0, 19).replace('T', ' ');
}

// في وضع الإعداد (بلا مستخدمين) يرى الجميع كل شيء.
export const seesAllShifts = () => {
  const u = currentUser();
  return !u || u.role === 'admin' || u.permissions.includes('all_shifts');
};
