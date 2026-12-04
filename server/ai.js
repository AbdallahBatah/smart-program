// الاتصال بنموذج Claude عبر واجهة Anthropic. بلا مكتبات: fetch المدمج في Node.
// المفتاح يُقرأ من متغير البيئة ANTHROPIC_API_KEY (في Replit: Secrets) ولا يُخزَّن في قاعدة البيانات.
import { HttpError } from './http.js';

const API_URL = 'https://api.anthropic.com/v1/messages';

export function aiConfig(env = process.env) {
  return { key: env.ANTHROPIC_API_KEY || '', model: env.AI_MODEL || 'claude-sonnet-5-5' };
}

export const aiEnabled = (env = process.env) => !!aiConfig(env).key;

// نداء واحد للنموذج. fetchImpl يُستبدل في الاختبارات.
export async function callClaude({ system, messages, tools, maxTokens = 2000 }, { fetchImpl = fetch, env = process.env } = {}) {
  const { key, model } = aiConfig(env);
  if (!key) throw new HttpError(503, 'المساعد الذكي غير مفعّل. أضف مفتاح ANTHROPIC_API_KEY في إعدادات التشغيل (Secrets) ثم أعد تشغيل البرنامج.');
  let res;
  try {
    res = await fetchImpl(API_URL, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-api-key': key, 'anthropic-version': '2023-06-01' },
      body: JSON.stringify({ model, max_tokens: maxTokens, system, messages, ...(tools ? { tools } : {}) }),
    });
  } catch {
    throw new HttpError(502, 'تعذر الاتصال بخدمة الذكاء الاصطناعي. تحقق من الإنترنت ثم حاول مرة أخرى.');
  }
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    if (res.status === 401) throw new HttpError(502, 'مفتاح الذكاء الاصطناعي غير صحيح. راجع ANTHROPIC_API_KEY.');
    if (res.status === 429) throw new HttpError(502, 'خدمة الذكاء الاصطناعي مشغولة الآن. حاول بعد قليل.');
    throw new HttpError(502, `خدمة الذكاء الاصطناعي أعادت خطأ: ${data?.error?.message || res.status}`);
  }
  return data;
}

export const textOf = (data) => (data.content || []).filter((b) => b.type === 'text').map((b) => b.text).join('\n').trim();

// يستخرج كائن JSON من ردّ النموذج حتى لو أحاطه بنص أو بعلامات كود.
export function jsonOf(data) {
  const text = textOf(data);
  const start = text.indexOf('{');
  const end = text.lastIndexOf('}');
  if (start < 0 || end <= start) throw new HttpError(502, 'ردّ الذكاء الاصطناعي غير مفهوم. حاول مرة أخرى.');
  try {
    return JSON.parse(text.slice(start, end + 1));
  } catch {
    throw new HttpError(502, 'ردّ الذكاء الاصطناعي غير مفهوم. حاول مرة أخرى.');
  }
}

// حلقة أدوات: النموذج يطلب بيانات من البرنامج (run) ثم يكتب الجواب.
export async function runWithTools({ system, messages, tools, run, maxSteps = 6, maxTokens = 2500 }, opts) {
  const convo = [...messages];
  for (let step = 0; step < maxSteps; step++) {
    const data = await callClaude({ system, messages: convo, tools, maxTokens }, opts);
    const calls = (data.content || []).filter((b) => b.type === 'tool_use');
    if (data.stop_reason !== 'tool_use' || !calls.length) return textOf(data);
    convo.push({ role: 'assistant', content: data.content });
    convo.push({
      role: 'user',
      content: calls.map((c) => {
        let out;
        try {
          out = run(c.name, c.input || {});
        } catch (err) {
          out = { error: String(err.message || err) };
        }
        return { type: 'tool_result', tool_use_id: c.id, content: JSON.stringify(out).slice(0, 20000) };
      }),
    });
  }
  throw new HttpError(502, 'السؤال احتاج خطوات كثيرة. اكتبه بصيغة أبسط.');
}
