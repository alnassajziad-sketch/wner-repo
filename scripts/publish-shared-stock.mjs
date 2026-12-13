// Rebuild the shared inventory bundle from a complete MAIN CSV and store it in the project's
// object storage, keeping a backup of the previous bundle. Dry-run unless --apply is passed.
import { createDecipheriv, createCipheriv, createHmac, randomBytes } from 'node:crypto';
import { gzipSync, gunzipSync } from 'node:zlib';
import { readFileSync } from 'node:fs';
import { basename } from 'node:path';

const API_URL = (process.env.MANUS_API_URL || '').replace(/\/+$/, '');
const API_KEY = process.env.MANUS_API_KEY || '';
const OBJECT = 'stockflow/current-inventory-main-v2.bundle.enc';
const BACKUP = 'private/stockflow-backups/current-inventory-before-last-update.bundle.enc';
const csvPath = process.argv[2];
const apply = process.argv.includes('--apply');

if (!API_URL || !API_KEY) { console.error('platform credentials missing'); process.exit(2); }
if (!csvPath) { console.error('usage: node scripts/publish-shared-stock.mjs <main.csv> [--apply]'); process.exit(2); }

const key = createHmac('sha256', API_KEY).update('stockflow-shared-inventory-v1').digest();
const decryptBundle = (encrypted) => {
  if (encrypted.subarray(0, 4).toString() !== 'SFI1') throw new Error('bad bundle header');
  const decipher = createDecipheriv('aes-256-gcm', key, encrypted.subarray(4, 16));
  decipher.setAuthTag(encrypted.subarray(16, 32));
  return Buffer.concat([decipher.update(encrypted.subarray(32)), decipher.final()]);
};
const encryptBundle = (plain) => {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  const body = Buffer.concat([cipher.update(plain), cipher.final()]);
  return Buffer.concat([Buffer.from('SFI1'), iv, cipher.getAuthTag(), body]);
};
const unpack = (bundle) => {
  if (bundle.subarray(0, 4).toString() === 'SFB2') {
    const metadataLength = bundle.readUInt32BE(4);
    const compressedLength = bundle.readUInt32BE(8);
    const bytes = gunzipSync(bundle.subarray(12, 12 + compressedLength));
    if (bytes.length !== metadataLength) throw new Error('metadata length mismatch');
    return JSON.parse(bytes.toString('utf8'));
  }
  const metadataLength = bundle.readUInt32BE(0);
  return JSON.parse(bundle.subarray(4, 4 + metadataLength).toString('utf8'));
};
const presign = async (operation, path) => {
  const response = await fetch(`${API_URL}/v1/storage/presign/${operation}?path=${encodeURIComponent(path)}`, { headers: { Authorization: `Bearer ${API_KEY}` } });
  const result = await response.json().catch(() => ({}));
  if (!response.ok || typeof result.url !== 'string') throw new Error(`presign ${operation} failed: ${response.status} ${result.error || ''}`);
  return result.url;
};

// ---- CSV parsing identical to the browser importer ----
const text = (v) => String(v ?? '').replace(/^\uFEFF/, '').trim();
const normalizeCode = (v) => {
  let code = text(v).toUpperCase().replace(/\s+/g, '').replace(/^[A-Z]+(?=\d)/, '');
  const parts = code.split('-');
  return parts.length > 1 ? [parts[0], ...parts.slice(1).map((p) => (/^\d+$/.test(p) ? String(Number(p)) : p))].join('-') : code;
};
const normalizePalletId = (v) => {
  const raw = text(v);
  if (/^\d+(?:\.\d+)?e\+?\d+$/i.test(raw)) return String(Math.round(Number(raw)));
  return raw.replace(/^(\d+)\.0+$/, '$1');
};
const number = (v) => {
  const raw = text(v).replace(/,/g, '');
  if (!raw || /^0x[0-9a-f]+$/i.test(raw)) return 0;
  const n = Number(raw);
  return Number.isFinite(n) ? n : 0;
};

const csv = readFileSync(csvPath, 'utf8');
const rows = [];
let field = ''; let row = []; let quoted = false;
for (let i = 0; i < csv.length; i += 1) {
  const ch = csv[i];
  if (quoted) {
    if (ch === '"') { if (csv[i + 1] === '"') { field += '"'; i += 1; } else quoted = false; }
    else field += ch;
    continue;
  }
  if (ch === '"' && field === '') quoted = true;
  else if (ch === ',') { row.push(field); field = ''; }
  else if (ch === '\n') { row.push(field); field = ''; rows.push(row); row = []; }
  else if (ch === '\r') { row.push(field); field = ''; rows.push(row); row = []; }
  else field += ch;
}
if (field.length || row.length) { row.push(field); rows.push(row); }

const headers = rows[0].map((h) => text(h).toLowerCase());
const idx = (pattern, fallback) => { const found = headers.findIndex((h) => pattern.test(h)); return found >= 0 ? found : fallback; };
const C = {
  pallet: idx(/^pallet$/, 0), code: idx(/^product code$/, 1), quantity: idx(/sum of quantity|^quantity$/, 2),
  key: idx(/المادة المطابقة|matching material/, 3), jeddahSales: idx(/مبيعات جدة|jeddah sales/, 4),
  riyadhSales: idx(/مبيعات الرياض|riyadh sales/, 5), jeddahStock: idx(/مخزون جدة|jeddah stock/, 6),
  riyadhStock: idx(/مخزون الرياض|riyadh stock/, 7), jeddahTransit: idx(/بالطريق جدة|jeddah transit/, 8),
  riyadhTransit: idx(/بالطريق الرياض|riyadh transit/, 9), totalStock: idx(/اجمالي المخزون|إجمالي المخزون|total stock/, 10),
  readyQty: idx(/كمية الجاهز|ready qty/, 11), destination: idx(/^pallet destination$/, 12), factorySales: idx(/مبيع 3 اشهر مصنف|factory sales/, 13),
};

const products = new Map();
const seen = new Map();
const pallets = new Map();
for (const r of rows.slice(1)) {
  const code = text(r[C.code]);
  const keyValue = r[C.key] || code;
  if (code) {
    const productKey = normalizeCode(keyValue);
    if (productKey && productKey !== '0' && productKey !== 'TOTAL') {
      let facts = seen.get(productKey);
      if (!facts) { facts = new Set(); seen.set(productKey, facts); }
      if (!facts.has(code)) {
        facts.add(code);
        const current = products.get(productKey) || { key: productKey, code, codes: [], jeddahStock: 0, riyadhStock: 0, jeddahSales: 0, riyadhSales: 0, jeddahTransit: 0, riyadhTransit: 0, totalStock: 0, readyQty: 0 };
        if (!current.codes.includes(code)) current.codes.push(code);
        current.jeddahStock += number(r[C.jeddahStock]); current.riyadhStock += number(r[C.riyadhStock]);
        current.jeddahSales += number(r[C.jeddahSales]); current.riyadhSales += number(r[C.riyadhSales]);
        current.jeddahTransit += number(r[C.jeddahTransit]); current.riyadhTransit += number(r[C.riyadhTransit]);
        current.totalStock += number(r[C.totalStock]); current.readyQty += number(r[C.readyQty]);
        const factorySales = text(r[C.factorySales]);
        if (factorySales && !/^0x[0-9a-f]+$/i.test(factorySales) && Number.isFinite(Number(factorySales))) current.factorySales = Number(factorySales);
        products.set(productKey, current);
      }
    }
  }
  const id = normalizePalletId(r[C.pallet]);
  const quantity = number(r[C.quantity]);
  if (!id || id === '0' || id.toUpperCase() === 'TOTAL' || !code || quantity <= 0) continue;
  let pallet = pallets.get(id);
  if (!pallet) { pallet = { id, currentDestination: text(r[C.destination]), lines: [] }; pallets.set(id, pallet); }
  const productKey = normalizeCode(keyValue);
  const line = pallet.lines.find((item) => item.productKey === productKey && item.productCode === code);
  if (line) line.quantity += quantity;
  else pallet.lines.push({ productKey, productCode: code, quantity });
}

// Keep manual destination choices from the currently stored workspace for matching pallets.
const currentUrl = await presign('get', OBJECT);
const currentResponse = await fetch(currentUrl);
let currentEncrypted = null;
let previousSummary = 'none';
if (currentResponse.ok) {
  currentEncrypted = Buffer.from(await currentResponse.arrayBuffer());
  const previous = unpack(decryptBundle(currentEncrypted));
  const destinations = new Map((previous.pallets || []).map((pallet) => [String(pallet.id), pallet.currentDestination]));
  for (const pallet of pallets.values()) {
    const saved = destinations.get(pallet.id);
    if (saved) pallet.currentDestination = saved;
  }
  previousSummary = `${previous.products?.length ?? 0} products, ${previous.pallets?.length ?? 0} pallets`;
}

const metadata = {
  source: basename(csvPath),
  products: [...products.values()].sort((a, b) => a.key.localeCompare(b.key)),
  pallets: [...pallets.values()],
};
const meters = metadata.pallets.reduce((total, pallet) => total + pallet.lines.reduce((sum, line) => sum + line.quantity, 0), 0);
const summary = {
  file: basename(csvPath), fileBytes: Buffer.byteLength(csv), rows: rows.length - 1,
  products: metadata.products.length, pallets: metadata.pallets.length, meters: Number(meters.toFixed(1)),
  jeddahStock: Number(metadata.products.reduce((s, p) => s + p.jeddahStock, 0).toFixed(1)),
  riyadhStock: Number(metadata.products.reduce((s, p) => s + p.riyadhStock, 0).toFixed(1)),
};
console.log('built', JSON.stringify(summary));
if (!apply) { console.log('dry run: pass --apply to store'); process.exit(0); }

// ---- backup current bundle, then store the new one ----
if (currentEncrypted) {
  const backupUrl = await presign('put', BACKUP);
  const backupResponse = await fetch(backupUrl, { method: 'PUT', headers: { 'Content-Type': 'application/octet-stream', 'Cache-Control': 'no-store' }, body: currentEncrypted });
  if (!backupResponse.ok) { console.error(`backup failed: ${backupResponse.status}`); process.exit(4); }
  console.log('backup stored; previous:', previousSummary);
}

const metadataBytes = Buffer.from(JSON.stringify(metadata));
const compressed = gzipSync(metadataBytes, { level: 9 });
const sourceBytes = readFileSync(csvPath);
const bundle = Buffer.alloc(12 + compressed.length + sourceBytes.length);
bundle.write('SFB2', 0, 'ascii');
bundle.writeUInt32BE(metadataBytes.length, 4);
bundle.writeUInt32BE(compressed.length, 8);
compressed.copy(bundle, 12);
sourceBytes.copy(bundle, 12 + compressed.length);

const encrypted = encryptBundle(bundle);
const roundTrip = unpack(decryptBundle(encrypted));
if (roundTrip.pallets.length !== metadata.pallets.length || roundTrip.products.length !== metadata.products.length) {
  console.error('round-trip verification failed; aborting');
  process.exit(5);
}
const putUrl = await presign('put', OBJECT);
const putResponse = await fetch(putUrl, { method: 'PUT', headers: { 'Content-Type': 'application/octet-stream', 'Cache-Control': 'no-store, no-cache, max-age=0, must-revalidate' }, body: encrypted });
if (!putResponse.ok) { console.error(`upload failed: ${putResponse.status}`); process.exit(6); }

const verifyUrl = await presign('get', OBJECT);
const verifyResponse = await fetch(verifyUrl);
const stored = unpack(decryptBundle(Buffer.from(await verifyResponse.arrayBuffer())));
console.log('stored and verified:', JSON.stringify({
  bundleBytes: encrypted.length,
  products: stored.products.length,
  pallets: stored.pallets.length,
  meters: Number(stored.pallets.reduce((t, p) => t + p.lines.reduce((s, l) => s + l.quantity, 0), 0).toFixed(1)),
  source: stored.source,
}));
