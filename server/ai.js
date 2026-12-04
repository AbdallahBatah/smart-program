// الاتصال بواجهة Gemini الرسمية عبر fetch المدمج في Node؛ لا يُحفظ المفتاح في قاعدة البيانات.
import { HttpError } from './http.js';

const API_URL = 'https://generativelanguage.googleapis.com/v1beta/models';

export function aiConfig(env = process.env) {
  return { key: env.GEMINI_API_KEY || '', model: env.GEMINI_MODEL || 'gemini-4-neon' };
}

export const aiEnabled = (env = process.env) => !!aiConfig(env).key;

function geminiParts(content) {
  if (typeof content === 'string') return [{ text: content }];
  if (!Array.isArray(content)) return [];
  return content.map((part) => {
    if (part.text !== undefined && part.type !== 'tool_result') return { text: part.text };
    if (part.type === 'image' && part.source?.type === 'base64') {
      return { inlineData: { mimeType: part.source.media_type, data: part.source.data } };
    }
    if (part.functionCall) return part;
    if (part.type === 'function_response') {
      return { functionResponse: { name: part.name, response: part.response } };
    }
    if (part.type === 'tool_result') {
      let response;
      try { response = JSON.parse(part.content); } catch { response = { result: part.content }; }
      return { functionResponse: { name: part.name, response } };
    }
    return part;
  });
}

// نداء واحد إلى Gemini. fetchImpl يُستبدل في الاختبارات.
export async function callGemini({ system, messages, tools, maxTokens = 2000 }, { fetchImpl = fetch, env = process.env } = {}) {
  const { key, model } = aiConfig(env);
  if (!key) throw new HttpError(503, 'المساعد الذكي غير مفعّل. أضف GEMINI_API_KEY في إعدادات Secrets ثم أعد تشغيل البرنامج.');
  let res;
  try {
    res = await fetchImpl(`${API_URL}/${encodeURIComponent(model)}:generateContent`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-goog-api-key': key },
      body: JSON.stringify({
        systemInstruction: { parts: [{ text: system }] },
        contents: messages.map((message) => ({
          role: message.role === 'assistant' ? 'model' : 'user',
          parts: geminiParts(message.content),
        })),
        generationConfig: { maxOutputTokens: maxTokens },
        ...(tools?.length ? { tools: [{ functionDeclarations: tools.map(({ name, description, input_schema }) => ({ name, description, parameters: input_schema })) }] } : {}),
      }),
    });
  } catch {
    throw new HttpError(502, 'تعذر الاتصال بخدمة الذكاء الاصطناعي. تحقق من الإنترنت ثم حاول مرة أخرى.');
  }
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    if (res.status === 401 || res.status === 403) throw new HttpError(502, 'مفتاح Gemini غير صحيح أو لا يملك صلاحية استخدام النموذج. راجع GEMINI_API_KEY.');
    if (res.status === 429) throw new HttpError(502, 'Gemini وصل إلى حد الاستخدام أو الحصة المتاحة. راجع الحصة في Google AI Studio أو حاول لاحقاً.');
    throw new HttpError(502, `خدمة Gemini أعادت خطأ: ${data?.error?.message || res.status}`);
  }
  return data;
}

export const textOf = (data) => (data.candidates?.[0]?.content?.parts || [])
  .filter((part) => typeof part.text === 'string').map((part) => part.text).join('\n').trim();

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
    const data = await callGemini({ system, messages: convo, tools, maxTokens }, opts);
    const parts = data.candidates?.[0]?.content?.parts || [];
    const calls = parts.filter((part) => part.functionCall).map((part) => part.functionCall);
    if (!calls.length) return textOf(data);
    // نعيد أجزاء Gemini كما هي، بما فيها بيانات التوقيع المطلوبة لبعض النماذج.
    convo.push({ role: 'assistant', content: parts });
    convo.push({
      role: 'user',
      content: calls.map((call) => {
        let out;
        try {
          out = run(call.name, call.args || {});
        } catch (err) {
          out = { error: String(err.message || err) };
        }
        const serialized = JSON.stringify(out);
        const response = serialized.length <= 20000 ? out : { truncated: true, result: serialized.slice(0, 20000) };
        return { type: 'function_response', name: call.name, response };
      }),
    });
  }
  throw new HttpError(502, 'السؤال احتاج خطوات كثيرة. اكتبه بصيغة أبسط.');
}
