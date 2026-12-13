// StockFlow production server: serves the built SPA from ./dist behind a single shared password.
// The password comes from the SITE_PASSWORD environment variable (never stored in the repository).
import { createServer } from 'node:http';
import { createCipheriv, createDecipheriv, createHmac, timingSafeEqual, randomBytes } from 'node:crypto';
import { readFile, stat } from 'node:fs/promises';
import { extname, join, normalize } from 'node:path';
import { gzipSync, gunzipSync } from 'node:zlib';

const PORT = Number(process.env.PORT) || 3000;
const ROOT = join(process.cwd(), 'dist');
const PASSWORD = process.env.SITE_PASSWORD || '';
const COOKIE = 'sf_session';
const MAX_AGE = 60 * 60 * 12; // session token valid 12 hours; cookie itself ends when the browser closes
const SIGNING_KEY = createHmac('sha256', 'stockflow-session-v2').update(PASSWORD).digest();
const PLATFORM_API_URL = process.env.MANUS_API_URL || '';
const PLATFORM_API_KEY = process.env.MANUS_API_KEY || '';
const STORAGE_OBJECT = 'stockflow/current-inventory-main-v2.bundle.enc';
const STORAGE_BACKUP_OBJECT = 'private/stockflow-backups/current-inventory-before-last-update.bundle.enc';
const STORAGE_ENCRYPTION_KEY = PLATFORM_API_KEY
  ? createHmac('sha256', PLATFORM_API_KEY).update('stockflow-shared-inventory-v1').digest()
  : null;
const MAX_BUNDLE_SIZE = 35 * 1024 * 1024;
let sharedWorkspaceCache = null;
let sharedWorkspaceCacheUntil = 0;
let inventoryWriteInFlight = false;

if (!PASSWORD) console.warn('SITE_PASSWORD is not set — every login attempt will be rejected.');

const TYPES = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg',
  '.ico': 'image/x-icon', '.woff2': 'font/woff2', '.woff': 'font/woff', '.webmanifest': 'application/manifest+json', '.txt': 'text/plain; charset=utf-8',
};

const sign = (payload) => createHmac('sha256', SIGNING_KEY).update(payload).digest('base64url');
function issueToken() {
  const payload = `${Math.floor(Date.now() / 1000) + MAX_AGE}.${randomBytes(9).toString('base64url')}`;
  return `${payload}.${sign(payload)}`;
}
function validToken(token) {
  if (!PASSWORD || !token) return false;
  const i = token.lastIndexOf('.');
  if (i < 0) return false;
  const payload = token.slice(0, i);
  const expected = Buffer.from(sign(payload));
  const given = Buffer.from(token.slice(i + 1));
  if (expected.length !== given.length || !timingSafeEqual(expected, given)) return false;
  return Number(payload.split('.')[0]) > Date.now() / 1000;
}
function passwordMatches(input) {
  if (!PASSWORD) return false;
  const a = createHmac('sha256', SIGNING_KEY).update(String(input)).digest();
  const b = createHmac('sha256', SIGNING_KEY).update(PASSWORD).digest();
  return timingSafeEqual(a, b);
}
const cookies = (req) => Object.fromEntries((req.headers.cookie || '').split(';').map((c) => c.trim().split('=')).filter((p) => p[0]).map(([k, ...v]) => [k, decodeURIComponent(v.join('='))]));

// Simple brute-force protection: 8 failed attempts per IP per 15 minutes.
const failures = new Map();
const clientIp = (req) => String(req.headers['x-forwarded-for'] || req.socket.remoteAddress || '').split(',')[0].trim();
function blocked(ip) {
  const f = failures.get(ip);
  if (!f) return false;
  if (Date.now() - f.first > 15 * 60 * 1000) { failures.delete(ip); return false; }
  return f.count >= 8;
}
function recordFailure(ip) {
  const f = failures.get(ip);
  if (!f || Date.now() - f.first > 15 * 60 * 1000) failures.set(ip, { count: 1, first: Date.now() });
  else f.count += 1;
}

const escapeHtml = (s) => s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
function loginPage(message = '', next = '/') {
  return `<!doctype html><html lang="ar" dir="rtl"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="robots" content="noindex,nofollow"><title>تسجيل الدخول · StockFlow</title>
<style>
*{box-sizing:border-box}body{margin:0;min-height:100vh;display:grid;place-items:center;background:#f4f7f7;font-family:"IBM Plex Sans Arabic",Tahoma,Arial,sans-serif;color:#22343f;padding:18px}
.card{width:min(400px,100%);background:#fff;border:1px solid #e3eaeb;border-radius:18px;padding:32px 28px;box-shadow:0 20px 60px #1a334214}
.brand{display:flex;align-items:center;gap:11px;margin-bottom:26px}.mark{width:42px;height:42px;border-radius:12px;background:#1a5f5f;display:grid;place-items:center;color:#fff;font-weight:700;font-size:19px}
.brand b{display:block;font-size:18px}.brand small{color:#7f9096;font-size:12px}h1{font-size:21px;margin:0 0 6px}p{margin:0 0 22px;color:#6c7d84;font-size:13px;line-height:1.7}
label{display:block;font-size:13px;font-weight:600;margin-bottom:7px}input{width:100%;padding:12px 14px;border:1px solid #d5dfe1;border-radius:10px;font-size:15px;font-family:inherit;outline:none;direction:ltr;text-align:right}
input:focus{border-color:#1a5f5f;box-shadow:0 0 0 3px #1a5f5f22}button{width:100%;margin-top:16px;padding:12px;border:0;border-radius:10px;background:#1a5f5f;color:#fff;font-size:15px;font-weight:600;font-family:inherit;cursor:pointer}
button:hover{background:#154d4d}.error{background:#fdecec;color:#b3261e;border-radius:9px;padding:10px 12px;font-size:13px;margin-bottom:16px}.foot{margin-top:20px;font-size:11.5px;color:#9aa8ad;text-align:center}
</style></head><body><main class="card"><div class="brand"><span class="mark">S</span><span><b>StockFlow</b><small>مركز المخزون · جدة والرياض</small></span></div>
<h1>تسجيل الدخول</h1><p>هذا الموقع خاص بفريق العمل. أدخل كلمة المرور للمتابعة.</p>
${message ? `<div class="error">${escapeHtml(message)}</div>` : ''}
<form method="post" action="/login"><input type="hidden" name="next" value="${escapeHtml(next)}"><label for="pw">كلمة المرور</label>
<input id="pw" name="password" type="password" autocomplete="current-password" required autofocus><button type="submit">دخول</button></form>
<div class="foot">ينتهي الدخول عند إغلاق المتصفح أو بعد 12 ساعة</div></main></body></html>`;
}

function send(res, status, body, headers = {}) {
  res.writeHead(status, { 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'same-origin', 'X-Frame-Options': 'SAMEORIGIN', ...headers });
  res.end(body);
}
const safeNext = (n) => (typeof n === 'string' && n.startsWith('/') && !n.startsWith('//') && !n.startsWith('/login')) ? n : '/';

async function readBody(req) {
  let body = '';
  for await (const chunk of req) { body += chunk; if (body.length > 4096) break; }
  return new URLSearchParams(body);
}

async function serveFile(req, res, pathname) {
  let rel = normalize(decodeURIComponent(pathname)).replace(/^(\.\.[/\\])+/, '');
  let file = join(ROOT, rel);
  if (!file.startsWith(ROOT)) return send(res, 403, 'Forbidden');
  let info = await stat(file).catch(() => null);
  if (!info || info.isDirectory()) {
    if (extname(rel)) return send(res, 404, 'Not found', { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' });
    file = join(ROOT, 'index.html');
  }
  const type = TYPES[extname(file)] || 'application/octet-stream';
  let data = await readFile(file);
  const immutable = file.includes(`${join(ROOT, 'assets')}`);
  const headers = { 'Content-Type': type, 'Cache-Control': immutable ? 'private, max-age=31536000, immutable' : 'no-store', Vary: 'Cookie, Accept-Encoding' };
  if (/gzip/.test(req.headers['accept-encoding'] || '') && /text|json|javascript|svg/.test(type) && data.length > 1024) {
    data = gzipSync(data); headers['Content-Encoding'] = 'gzip';
  }
  send(res, 200, req.method === 'HEAD' ? '' : data, headers);
}

function apiHeaders() {
  if (!PLATFORM_API_URL || !PLATFORM_API_KEY) throw new Error('خدمة التخزين الدائم غير متاحة في إعدادات الخادم.');
  return { Authorization: `Bearer ${PLATFORM_API_KEY}` };
}
async function presignedStorageUrl(operation, storageObject = STORAGE_OBJECT) {
  const base = PLATFORM_API_URL.replace(/\/+$/, '');
  const endpoint = `${base}/v1/storage/presign/${operation}?path=${encodeURIComponent(storageObject)}`;
  const response = await fetch(endpoint, { headers: apiHeaders() });
  const result = await response.json().catch(() => ({}));
  if (!response.ok || typeof result.url !== 'string') {
    throw new Error(result.error || `فشل تهيئة التخزين الدائم (${response.status}).`);
  }
  return result.url;
}
function encryptBundle(plain) {
  if (!STORAGE_ENCRYPTION_KEY) throw new Error('مفتاح التخزين الآمن غير متاح في الخادم.');
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', STORAGE_ENCRYPTION_KEY, iv);
  const encrypted = Buffer.concat([cipher.update(plain), cipher.final()]);
  return Buffer.concat([Buffer.from('SFI1'), iv, cipher.getAuthTag(), encrypted]);
}
function decryptBundle(encrypted) {
  if (!STORAGE_ENCRYPTION_KEY || encrypted.length < 32 || encrypted.subarray(0, 4).toString() !== 'SFI1') {
    throw new Error('نسخة المصنف المخزنة غير صالحة.');
  }
  const iv = encrypted.subarray(4, 16);
  const tag = encrypted.subarray(16, 32);
  const decipher = createDecipheriv('aes-256-gcm', STORAGE_ENCRYPTION_KEY, iv);
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(encrypted.subarray(32)), decipher.final()]);
}
function unpackBundle(bundle) {
  if (bundle.length < 5) throw new Error('ملف المصنف غير مكتمل.');
  let metadataBytes;
  let originalFileBytes;
  if (bundle.subarray(0, 4).toString() === 'SFB2') {
    if (bundle.length < 13) throw new Error('ترويسة حزمة المصنف المضغوطة غير مكتملة.');
    const metadataLength = bundle.readUInt32BE(4);
    const compressedLength = bundle.readUInt32BE(8);
    const dataOffset = 12 + compressedLength;
    if (!metadataLength || metadataLength > 24 * 1024 * 1024 || !compressedLength || dataOffset >= bundle.length) {
      throw new Error('بيانات المصنف المضغوطة غير صالحة.');
    }
    try { metadataBytes = gunzipSync(bundle.subarray(12, dataOffset), { maxOutputLength: 24 * 1024 * 1024 }); }
    catch { throw new Error('تعذر فك ضغط بيانات المصنف.'); }
    if (metadataBytes.length !== metadataLength) throw new Error('حجم بيانات المصنف بعد فك الضغط غير مطابق.');
    originalFileBytes = bundle.length - dataOffset;
  } else {
    const metadataLength = bundle.readUInt32BE(0);
    if (!metadataLength || metadataLength > 24 * 1024 * 1024 || 4 + metadataLength >= bundle.length) {
      throw new Error('بيانات المصنف المرفقة غير صالحة.');
    }
    metadataBytes = bundle.subarray(4, 4 + metadataLength);
    originalFileBytes = bundle.length - 4 - metadataLength;
  }
  let metadata;
  try { metadata = JSON.parse(metadataBytes.toString('utf8')); }
  catch { throw new Error('تعذر قراءة بيانات المصنف المعالجة.'); }
  if (!metadata || !Array.isArray(metadata.products) || !Array.isArray(metadata.pallets) || metadata.products.length > 50000 || metadata.pallets.length > 20000) {
    throw new Error('تركيب بيانات المصنف غير صالح أو يتجاوز الحد المسموح.');
  }
  for (const product of metadata.products) {
    if (!product || typeof product.key !== 'string' || typeof product.code !== 'string') throw new Error('توجد بيانات صنف غير صالحة في المصنف.');
  }
  for (const pallet of metadata.pallets) {
    if (!pallet || (typeof pallet.id !== 'string' && typeof pallet.id !== 'number') || !Array.isArray(pallet.lines)) throw new Error('توجد بيانات باليت غير صالحة في المصنف.');
  }
  const source = String(metadata.source || 'مصنف مخزون مشترك').replace(/[\\/\0]/g, '').slice(0, 160);
  return {
    workspace: { source, products: metadata.products, packingLines: [], pallets: normalizePallets(metadata.pallets) },
    originalFileBytes,
  };
}
const normalizePalletId = (value) => {
  const raw = String(value ?? '').trim();
  if (/^\d+(?:\.\d+)?e\+?\d+$/i.test(raw)) return String(Math.round(Number(raw)));
  return raw.replace(/^(\d+)\.0+$/, '$1');
};
function normalizePallets(pallets) {
  const merged = new Map();
  for (const pallet of pallets) {
    const id = normalizePalletId(pallet?.id);
    if (!id || id === '0') continue;
    const existing = merged.get(id);
    if (!existing) {
      merged.set(id, { ...pallet, id, lines: (pallet.lines || []).map((line) => ({ ...line })) });
      continue;
    }
    for (const line of pallet.lines || []) {
      const same = existing.lines.find((item) => item.productKey === line.productKey && item.productCode === line.productCode);
      if (same) same.quantity += Number(line.quantity || 0);
      else existing.lines.push({ ...line });
    }
  }
  return [...merged.values()];
}
const normalizeProductKey = (value) => {
  const code = String(value ?? '').trim().toUpperCase().replace(/\s+/g, '').replace(/^[A-Z]+(?=\d)/, '');
  const parts = code.split('-');
  return parts.length > 1 ? [parts[0], ...parts.slice(1).map((part) => /^\d+$/.test(part) ? String(Number(part)) : part)].join('-') : code;
};
function inventoryChange(previous, incoming) {
  if (!previous) return { removedProducts: 0, removedPallets: 0 };
  const newProducts = new Set(incoming.products.map((item) => normalizeProductKey(item.key)));
  const newPallets = new Set(incoming.pallets.map((item) => String(item.id)));
  return {
    removedProducts: previous.products.filter((item) => !newProducts.has(normalizeProductKey(item.key))).length,
    removedPallets: previous.pallets.filter((item) => !newPallets.has(String(item.id))).length,
  };
}

async function storeSharedBundle(bundle, incomingWorkspace, originalFileBytes = 0) {
  const encrypted = encryptBundle(bundle);
  const currentUrl = await presignedStorageUrl('get');
  const currentResponse = await fetch(currentUrl);
  let backupCreated = false;
  let change = { removedProducts: 0, removedPallets: 0 };
  if (currentResponse.status === 403) {
    throw new Error('تعذر التحقق من المخزون المشترك الحالي (HTTP 403)؛ أوقف الخادم الاستبدال لتجنب فقدان البيانات.');
  }
  if (currentResponse.status !== 404) {
    if (!currentResponse.ok) throw new Error(`تعذر قراءة النسخة الحالية قبل الحفظ (${currentResponse.status}).`);
    const currentEncrypted = Buffer.from(await currentResponse.arrayBuffer());
    const currentWorkspace = unpackBundle(decryptBundle(currentEncrypted)).workspace;
    // MAIN is authoritative: the incoming file may legitimately contain fewer products.
    change = inventoryChange(currentWorkspace, incomingWorkspace);
    const backupUrl = await presignedStorageUrl('put', STORAGE_BACKUP_OBJECT);
    const backupResponse = await fetch(backupUrl, { method: 'PUT', headers: { 'Content-Type': 'application/octet-stream', 'Cache-Control': 'no-store, no-cache, max-age=0, must-revalidate' }, body: currentEncrypted });
    if (!backupResponse.ok) throw new Error(`تعذر إنشاء النسخة الاحتياطية المشفرة (${backupResponse.status})؛ لم يتم استبدال المخزون.`);
    backupCreated = true;
  }
  const url = await presignedStorageUrl('put');
  const response = await fetch(url, { method: 'PUT', headers: { 'Content-Type': 'application/octet-stream', 'Cache-Control': 'no-store, no-cache, max-age=0, must-revalidate' }, body: encrypted });
  if (!response.ok) throw new Error(`تعذر حفظ المصنف في التخزين الدائم (${response.status}).`);
  console.log(`Shared inventory stored: ${incomingWorkspace.products.length} products, ${incomingWorkspace.pallets.length} pallets, uploaded file ${originalFileBytes} bytes, removed ${change.removedProducts} products and ${change.removedPallets} pallets, backup ${backupCreated ? 'created' : 'not needed'}.`);
  return backupCreated;
}
async function loadSharedWorkspace() {
  if (sharedWorkspaceCache && Date.now() < sharedWorkspaceCacheUntil) return sharedWorkspaceCache;
  const url = await presignedStorageUrl('get');
  const response = await fetch(url);
  // S3-compatible stores can return 403 for a missing key when bucket listing is disabled.
  if (response.status === 403 || response.status === 404) return null;
  if (!response.ok) throw new Error(`تعذر قراءة المصنف المشترك (${response.status}).`);
  const plain = decryptBundle(Buffer.from(await response.arrayBuffer()));
  return unpackBundle(plain).workspace;
}
async function sendSharedStock(req, res) {
  try {
    if ((!PLATFORM_API_URL || !PLATFORM_API_KEY) && process.env.NODE_ENV !== 'production') {
      const localSnapshot = JSON.parse(await readFile(join(process.cwd(), 'public', 'stock.json'), 'utf8'));
      return send(res, 200, JSON.stringify(localSnapshot), {
        'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', 'X-Inventory-Source': 'local-snapshot',
      });
    }
    const workspace = await loadSharedWorkspace();
    if (workspace) {
      sharedWorkspaceCache = workspace;
      sharedWorkspaceCacheUntil = Date.now() + 5000;
      return send(res, 200, JSON.stringify(workspace), { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
    }
    if (!sharedWorkspaceCache) sharedWorkspaceCache = JSON.parse(await readFile(join(process.cwd(), 'public', 'stock.json'), 'utf8'));
    sharedWorkspaceCacheUntil = Date.now() + 5000;
    return send(res, 200, JSON.stringify(sharedWorkspaceCache), { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  } catch (error) {
    console.error('Shared inventory read failed:', error instanceof Error ? error.message : 'unknown error');
    return send(res, 503, JSON.stringify({ error: 'تعذر الوصول إلى المصنف المشترك حاليًا.' }), { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  }
}
async function acceptSharedInventory(req, res) {
  if (inventoryWriteInFlight) return send(res, 409, JSON.stringify({ error: 'يوجد تحديث مخزون آخر قيد الحفظ؛ أعد المحاولة بعد انتهائه.' }), { 'Content-Type': 'application/json; charset=utf-8' });
  inventoryWriteInFlight = true;
  const contentLength = Number(req.headers['content-length'] || 0);
  if (contentLength > MAX_BUNDLE_SIZE) {
    inventoryWriteInFlight = false;
    return send(res, 413, JSON.stringify({ error: 'حجم المصنف يتجاوز الحد المسموح (35 ميغابايت).' }), { 'Content-Type': 'application/json; charset=utf-8' });
  }
  try {
    const chunks = [];
    let length = 0;
    for await (const chunk of req) {
      length += chunk.length;
      if (length > MAX_BUNDLE_SIZE) return send(res, 413, JSON.stringify({ error: 'حجم المصنف يتجاوز الحد المسموح (35 ميغابايت).' }), { 'Content-Type': 'application/json; charset=utf-8' });
      chunks.push(Buffer.from(chunk));
    }
    const bundle = Buffer.concat(chunks, length);
    const { workspace, originalFileBytes } = unpackBundle(bundle);
    const backupCreated = await storeSharedBundle(bundle, workspace, originalFileBytes);
    sharedWorkspaceCache = workspace;
    sharedWorkspaceCacheUntil = Date.now() + 5000;
    return send(res, 200, JSON.stringify({ ok: true, source: workspace.source, products: workspace.products.length, pallets: workspace.pallets.length, originalFileBytes, backupCreated }), { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  } catch (error) {
    console.error('Shared inventory upload failed:', error instanceof Error ? error.message : 'unknown error');
    const message = error instanceof Error ? error.message : 'تعذر حفظ المصنف المشترك.';
    return send(res, 400, JSON.stringify({ error: message }), { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  } finally {
    inventoryWriteInFlight = false;
  }
}

createServer(async (req, res) => {
  try {
    const url = new URL(req.url || '/', 'http://localhost');
    const { pathname } = url;
    if (pathname === '/healthz') return send(res, 200, 'ok', { 'Content-Type': 'text/plain', 'Cache-Control': 'no-store' });
    if (pathname === '/client-config' && req.method === 'GET') {
      return send(res, 200, JSON.stringify({ sentryDsn: process.env.VITE_SENTRY_DSN || '' }), {
        'Content-Type': 'application/json; charset=utf-8',
        'Cache-Control': 'no-store',
      });
    }

    if (pathname === '/login' && req.method === 'POST') {
      const ip = clientIp(req);
      const form = await readBody(req);
      const next = safeNext(form.get('next'));
      if (blocked(ip)) return send(res, 429, loginPage('محاولات كثيرة غير صحيحة. حاول مجددًا بعد 15 دقيقة.', next), { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
      if (!passwordMatches(form.get('password') || '')) {
        recordFailure(ip);
        return send(res, 401, loginPage('كلمة المرور غير صحيحة.', next), { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
      }
      failures.delete(ip);
      return send(res, 303, '', { Location: next, 'Cache-Control': 'no-store', 'Set-Cookie': `${COOKIE}=${issueToken()}; Path=/; HttpOnly; Secure; SameSite=None` });
    }
    if (pathname === '/logout') {
      return send(res, 303, '', { Location: '/login', 'Cache-Control': 'no-store', 'Set-Cookie': `${COOKIE}=; Path=/; Max-Age=0; HttpOnly; Secure; SameSite=None` });
    }

    const authed = validToken(cookies(req)[COOKIE]);
    if (pathname === '/auth/status') return send(res, authed ? 204 : 401, '', { 'Cache-Control': 'no-store' });
    if (pathname === '/login') {
      if (authed) return send(res, 303, '', { Location: '/' });
      return send(res, 200, loginPage('', safeNext(url.searchParams.get('next'))), { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
    }
    if (!authed) {
      const wantsHtml = (req.headers.accept || '').includes('text/html');
      if (wantsHtml && req.method === 'GET') return send(res, 303, '', { Location: `/login?next=${encodeURIComponent(pathname + url.search)}`, 'Cache-Control': 'no-store' });
      return send(res, 401, JSON.stringify({ error: 'unauthorized' }), { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
    }
    if (pathname === '/api/inventory' && req.method === 'PUT') return await acceptSharedInventory(req, res);
    if (pathname === '/stock.json' && (req.method === 'GET' || req.method === 'HEAD')) return await sendSharedStock(req, res);
    if (req.method !== 'GET' && req.method !== 'HEAD') return send(res, 405, 'Method not allowed');
    return await serveFile(req, res, pathname);
  } catch (error) {
    console.error(error);
    send(res, 500, 'Server error', { 'Content-Type': 'text/plain' });
  }
}).listen(PORT, '0.0.0.0', () => {
  console.log(`StockFlow listening on ${PORT}`);
  setTimeout(logSharedInventoryHealth, 1500).unref();
});

function inventoryHealth(workspace) {
  const products = Array.isArray(workspace?.products) ? workspace.products : null;
  const pallets = Array.isArray(workspace?.pallets) ? workspace.pallets : null;
  if (!products || !pallets) return { valid: false, reason: 'products/pallets are not arrays' };
  const ids = pallets.map((pallet) => String(pallet?.id ?? ''));
  if (ids.some((id) => !id || id === '0')) return { valid: false, reason: 'empty or zero pallet id' };
  if (new Set(ids).size !== ids.length) return { valid: false, reason: 'duplicate pallet ids' };
  const meters = pallets.reduce((total, pallet) => total + (pallet.lines || []).reduce((sum, line) => sum + Number(line?.quantity || 0), 0), 0);
  return { valid: true, products: products.length, pallets: pallets.length, meters: Number(meters.toFixed(1)), source: workspace.source };
}

async function logSharedInventoryHealth() {
  try {
    if (!PLATFORM_API_URL || !PLATFORM_API_KEY) {
      const local = JSON.parse(await readFile(join(process.cwd(), 'public', 'stock.json'), 'utf8'));
      const localHealth = inventoryHealth(local);
      console.log(`Bundled inventory check: ${localHealth.valid ? 'valid JSON' : `INVALID (${localHealth.reason})`}, ${localHealth.products} products, ${localHealth.pallets} pallets, ${localHealth.meters} meters.`);
      return;
    }
    const workspace = await loadSharedWorkspace();
    if (!workspace) return console.log('Shared inventory check: no bundle stored yet.');
    const health = inventoryHealth(workspace);
    console.log(health.valid
      ? `Shared inventory check: valid JSON, ${health.products} products, ${health.pallets} pallets, ${health.meters} meters, source ${health.source}.`
      : `Shared inventory check: INVALID (${health.reason}).`);
  } catch (error) {
    console.error('Shared inventory check failed:', error instanceof Error ? error.message : 'unknown error');
  }
}
