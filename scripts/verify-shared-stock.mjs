// Read-only verification of the shared inventory bundle that /stock.json serves.
// Uses the platform storage credentials already present in the runtime environment and prints
// only aggregate facts, never the key or the bundle contents.
import { createDecipheriv, createHmac } from 'node:crypto';
import { gunzipSync } from 'node:zlib';

const API_URL = (process.env.MANUS_API_URL || '').replace(/\/+$/, '');
const API_KEY = process.env.MANUS_API_KEY || '';
const OBJECT = process.env.STOCKFLOW_OBJECT || 'stockflow/current-inventory-main-v2.bundle.enc';

if (!API_URL || !API_KEY) {
  console.error('MANUS_API_URL / MANUS_API_KEY are not available in this environment.');
  process.exit(2);
}

const key = createHmac('sha256', API_KEY).update('stockflow-shared-inventory-v1').digest();

function decryptBundle(encrypted) {
  if (encrypted.length < 32 || encrypted.subarray(0, 4).toString() !== 'SFI1') throw new Error('bundle header invalid');
  const iv = encrypted.subarray(4, 16);
  const tag = encrypted.subarray(16, 32);
  const decipher = createDecipheriv('aes-256-gcm', key, iv);
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(encrypted.subarray(32)), decipher.final()]);
}

function unpackBundle(bundle) {
  let metadataBytes;
  if (bundle.subarray(0, 4).toString() === 'SFB2') {
    const metadataLength = bundle.readUInt32BE(4);
    const compressedLength = bundle.readUInt32BE(8);
    const dataOffset = 12 + compressedLength;
    metadataBytes = gunzipSync(bundle.subarray(12, dataOffset));
    if (metadataBytes.length !== metadataLength) throw new Error('metadata length mismatch');
  } else {
    const metadataLength = bundle.readUInt32BE(0);
    metadataBytes = bundle.subarray(4, 4 + metadataLength);
  }
  return JSON.parse(metadataBytes.toString('utf8'));
}

const presign = await fetch(`${API_URL}/v1/storage/presign/get?path=${encodeURIComponent(OBJECT)}`, {
  headers: { Authorization: `Bearer ${API_KEY}` },
});
const signed = await presign.json().catch(() => ({}));
if (!presign.ok || typeof signed.url !== 'string') {
  console.error(`presign failed: HTTP ${presign.status} ${signed.error || ''}`.trim());
  process.exit(3);
}

const download = await fetch(signed.url);
if (!download.ok) {
  console.error(`bundle download failed: HTTP ${download.status}`);
  process.exit(4);
}
const encrypted = Buffer.from(await download.arrayBuffer());
const metadata = unpackBundle(decryptBundle(encrypted));

const problems = [];
if (!Array.isArray(metadata.products)) problems.push('products is not an array');
if (!Array.isArray(metadata.pallets)) problems.push('pallets is not an array');
for (const field of ['jeddahStock', 'riyadhStock', 'jeddahSales', 'riyadhSales', 'jeddahTransit', 'riyadhTransit', 'totalStock', 'readyQty']) {
  if (Array.isArray(metadata.products) && metadata.products.some((p) => !Number.isFinite(Number(p?.[field])))) problems.push(`non-numeric ${field}`);
}
if (Array.isArray(metadata.pallets)) {
  const ids = metadata.pallets.map((p) => String(p?.id ?? ''));
  if (ids.some((id) => !id || id === '0')) problems.push('empty or zero pallet id');
  if (new Set(ids).size !== ids.length) problems.push('duplicate pallet ids');
  if (metadata.pallets.some((p) => !Array.isArray(p?.lines))) problems.push('pallet without lines array');
}

const products = Array.isArray(metadata.products) ? metadata.products : [];
const pallets = Array.isArray(metadata.pallets) ? metadata.pallets : [];
const sum = (field) => products.reduce((total, product) => total + Number(product?.[field] || 0), 0);
const meters = pallets.reduce((total, pallet) => total + (pallet.lines || []).reduce((lineTotal, line) => lineTotal + Number(line?.quantity || 0), 0), 0);

console.log(JSON.stringify({
  object: OBJECT,
  bundleBytes: encrypted.length,
  jsonBytes: Buffer.byteLength(JSON.stringify(metadata)),
  source: metadata.source,
  products: products.length,
  pallets: pallets.length,
  uniquePalletIds: new Set(pallets.map((p) => String(p.id))).size,
  palletLines: pallets.reduce((total, pallet) => total + (pallet.lines || []).length, 0),
  palletMeters: Number(meters.toFixed(1)),
  jeddahStock: Number(sum('jeddahStock').toFixed(1)),
  riyadhStock: Number(sum('riyadhStock').toFixed(1)),
  transit: Number((sum('jeddahTransit') + sum('riyadhTransit')).toFixed(1)),
  sales: Number((sum('jeddahSales') + sum('riyadhSales')).toFixed(1)),
  readyQty: Number(sum('readyQty').toFixed(1)),
  valid: problems.length === 0,
  problems: [...new Set(problems)],
}, null, 2));
