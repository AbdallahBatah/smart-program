import { offlineHandle, noteOnline } from './offline.js';

// خطأ من الخادم برسالته العربية واسم الحقل المعني إن وجد.
export class ApiError extends Error {
  constructor(message, field = null, status = 0) {
    super(message);
    this.field = field;
    this.status = status;
  }
}

// عند انقطاع الاتصال يُجاب الطلب من النسخة المحلية إن أمكن (البيع والبحث عن المواد)، وإلا برسالة واضحة.
async function offline(method, path, body) {
  let handled;
  try {
    handled = await offlineHandle(method, path, body);
  } catch (err) {
    throw new ApiError(err.message, err.field || null);
  }
  if (handled) return handled;
  throw new ApiError('تعذّر الاتصال بالخادم. تأكد من الإنترنت ثم أعد المحاولة.');
}

// المدير على نسخة الويب: تحذير واحد في الجلسة قبل أول عملية تُنفَّذ في جهاز الصيدلية، ثم القرار له.
const NO_WARN = /^\/api\/(login|logout|ai|mirror|sync|cash\/(vouchers|categories)|accounting|accounts\/opening|cheques)(\/|$)/;
let dataChannel = null;
async function request(method, path, body) {
  if (method !== 'GET' && window.__mirrorWarn && !window.__mirrorWarned && !NO_WARN.test(path)) {
    if (!(await window.__mirrorWarn())) throw new ApiError('أُلغيت العملية', null, 0);
    window.__mirrorWarned = true;
  }
  let res;
  try {
    res = await fetch(path, {
      method,
      headers: body ? { 'Content-Type': 'application/json' } : undefined,
      body: body ? JSON.stringify(body) : undefined,
    });
  } catch {
    return (await offline(method, path, body)).data;
  }
  // الخادم نائم أو غير متاح خلف البوابة: يُعامل كانقطاع.
  if ([502, 503, 504].includes(res.status) && !(res.headers.get('content-type') || '').includes('json')) return (await offline(method, path, body)).data;
  let data = null;
  try {
    data = await res.json();
  } catch {
    /* رد بلا محتوى */
  }
  // انتهت الجلسة: العودة إلى شاشة الدخول.
  if (res.status === 401 && !['/api/login', '/api/me'].includes(path) && !window.__reloading) { window.__reloading = true; location.reload(); }
  if (!res.ok) throw new ApiError(data?.error || 'حدث خطأ غير متوقع', data?.field, res.status);
  // نسخة المتابعة: الإدخال حُفظ طلباً يُنفَّذ في الصيدلية. يُبلَّغ المستخدم بدل متابعة الشاشة كأنه حُفظ.
  if (res.status === 202 && data?.queued) { window.dispatchEvent(new Event('mirror-queued')); throw new ApiError(data.message, null, 202); }
  noteOnline(method, path.split('?')[0], data);
  // أي حفظ ناجح يُعلن للشاشات المفتوحة (في هذه النافذة وغيرها) لتحدّث أرقامها فوراً.
  if (method !== 'GET' && !/^\/api\/(ai|login|logout|sync)/.test(path)) {
    try { window.dispatchEvent(new Event('pharmacy-data')); (dataChannel ||= new BroadcastChannel('pharmacy-data')).postMessage(1); } catch { /* متصفح بلا قنوات */ }
  }
  return data;
}

export const api = {
  get: (path) => request('GET', path),
  post: (path, body) => request('POST', path, body),
  put: (path, body) => request('PUT', path, body),
  del: (path) => request('DELETE', path),
};

// القوائم المشتركة (ضرائب، تصنيفات، رفوف، أسماء علمية، موردون) تُحمَّل مرة وتُحدَّث عند التغيير.
export const lookups = { taxes: [], categories: [], shelves: [], scientific_names: [], suppliers: [], settings: {} };

export async function refreshLookups() {
  Object.assign(lookups, await api.get('/api/lookups'));
  return lookups;
}
