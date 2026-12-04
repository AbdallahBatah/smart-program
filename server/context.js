// سياق الطلب الحالي (المستخدم الداخل) متاح لكل ما يُستدعى أثناء الطلب، حتى عبر await.
import { AsyncLocalStorage } from 'node:async_hooks';

export const requestContext = new AsyncLocalStorage();
export const currentUser = () => requestContext.getStore()?.user || null;
export const currentUserName = () => currentUser()?.name || null;

// هل يرى المستخدم الحالي الكلفة والربح؟ في وضع الإعداد (بلا مستخدمين) يرى الجميع كل شيء.
export const canSeeCost = () => { const u = currentUser(); return !u || u.permissions.includes('see_cost'); };

// يحذف حقول الكلفة والربح من الرد لمن لا يملك صلاحية رؤيتها.
const COST_KEYS = new Set(['cost_fils', 'profit_fils', 'cost_value_fils', 'unit_cost_fils']);
export function hideCost(value) {
  if (Array.isArray(value)) { value.forEach(hideCost); return value; }
  if (value && typeof value === 'object') {
    for (const key of Object.keys(value)) {
      if (COST_KEYS.has(key)) delete value[key];
      else hideCost(value[key]);
    }
  }
  return value;
}
