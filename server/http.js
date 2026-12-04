import { currentUserName } from './context.js';
import { createReadStream, statSync } from 'node:fs';
import { extname, join, normalize, sep } from 'node:path';
import { createGzip, constants as zlibConstants } from 'node:zlib';

// خطأ يُعاد للمستخدم برسالة عربية واضحة ورمز حالة.
export class HttpError extends Error {
  constructor(status, message, field = null) {
    super(message);
    this.status = status;
    this.field = field;
  }
}

export const bad = (message, field = null) => new HttpError(400, message, field);
export const notFound = (message = 'السجل غير موجود') => new HttpError(404, message);

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.webmanifest': 'application/manifest+json',
};

export function createRouter() {
  const routes = [];
  const add = (method) => (pattern, handler) => {
    const keys = [];
    const regex = new RegExp(
      '^' + pattern.replace(/:([a-z_]+)/gi, (_, k) => (keys.push(k), '([^/]+)')) + '$'
    );
    routes.push({ method, regex, keys, handler });
  };
  return {
    get: add('GET'),
    post: add('POST'),
    put: add('PUT'),
    delete: add('DELETE'),
    match(method, path) {
      for (const r of routes) {
        if (r.method !== method) continue;
        const m = r.regex.exec(path);
        if (m) {
          const params = {};
          try { r.keys.forEach((k, i) => (params[k] = decodeURIComponent(m[i + 1]))); } catch { throw new HttpError(400, 'الرابط غير صحيح'); }
          return { handler: r.handler, params };
        }
      }
      return null;
    },
  };
}

export async function readJson(req, limit = 1_000_000) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > limit) throw new HttpError(413, 'حجم الطلب أكبر من المسموح');
    chunks.push(chunk);
  }
  if (!chunks.length) return {};
  let data;
  try {
    data = JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } catch {
    throw bad('صيغة البيانات غير صحيحة');
  }
  // اسم المستخدم على المستندات يأتي من الدخول، لا مما يرسله المتصفح.
  const user = currentUserName();
  if (user && data && typeof data === 'object' && !Array.isArray(data)) data.user_name = user;
  return data;
}

export function sendJson(res, status, body) {
  const data = JSON.stringify(body);
  const headers = {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
  };
  const encoding = String(res.req?.headers['accept-encoding'] || '').split(',')
    .map((entry) => entry.trim().split(';')).find(([name]) => name.toLowerCase() === 'gzip');
  const quality = encoding?.slice(1).find((part) => part.trim().startsWith('q='));
  const acceptsGzip = !!encoding && (!quality || Number(quality.trim().slice(2)) > 0);
  if (status === 200 && res.req?.method === 'GET' && Buffer.byteLength(data || '') >= 4096) {
    headers.Vary = 'Accept-Encoding';
    if (acceptsGzip) {
      res.writeHead(status, { ...headers, 'Content-Encoding': 'gzip' });
      const compressed = createGzip({ level: zlibConstants.Z_BEST_SPEED });
      compressed.on('error', () => res.destroy());
      res.once('close', () => compressed.destroy());
      compressed.pipe(res);
      compressed.end(data);
      return;
    }
  }
  res.writeHead(status, headers);
  res.end(data);
}

// يخدم الملفات الثابتة من مجلد واحد فقط ويمنع الخروج منه.
export function serveStatic(res, root, urlPath) {
  let decoded;
  try { decoded = decodeURIComponent(urlPath); } catch { return false; }
  if (decoded.includes('\0')) return false;
  const rel = normalize(decoded).replace(/^([/\\])+/, '');
  let file = join(root, rel || 'index.html');
  if (file !== root && !file.startsWith(root + sep)) return false;
  let stat;
  try {
    stat = statSync(file);
    if (stat.isDirectory()) {
      file = join(file, 'index.html');
      stat = statSync(file);
    }
  } catch {
    return false;
  }
  res.writeHead(200, {
    'Content-Type': MIME[extname(file)] || 'application/octet-stream',
    'Content-Length': stat.size,
    'Cache-Control': 'no-cache',
  });
  createReadStream(file).pipe(res);
  return true;
}

export function intParam(value, name = 'المعرّف') {
  const n = Number(value);
  if (!Number.isInteger(n) || n <= 0) throw bad(`${name} غير صحيح`);
  return n;
}
