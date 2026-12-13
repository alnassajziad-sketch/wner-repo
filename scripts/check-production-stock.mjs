#!/usr/bin/env node
/**
 * Authenticated production smoke test for StockFlow /stock.json.
 * Supply the active site's Cookie header through STOCKFLOW_COOKIE; do not commit it.
 * This intentionally does not automate or bypass Manus OAuth.
 */
const origin = (process.env.STOCKFLOW_ORIGIN || 'https://stockflow-gbpveql3.manus.space').replace(/\/$/, '');
const cookie = process.env.STOCKFLOW_COOKIE;
if (!cookie) {
  console.error('Set STOCKFLOW_COOKIE to an authorized active session Cookie header.');
  process.exit(2);
}
const started = performance.now();
const response = await fetch(`${origin}/stock.json`, {
  headers: { Cookie: cookie, 'Cache-Control': 'no-cache', Pragma: 'no-cache', Accept: 'application/json' },
  redirect: 'manual',
});
const elapsedMs = Math.round(performance.now() - started);
const cacheControl = response.headers.get('cache-control') || '';
const body = await response.text();
if (!response.ok) {
  console.error(JSON.stringify({ ok: false, status: response.status, location: response.headers.get('location'), cacheControl, elapsedMs, response: body.slice(0, 300) }, null, 2));
  process.exit(1);
}
let stock;
try { stock = JSON.parse(body); } catch {
  console.error(JSON.stringify({ ok: false, status: response.status, cacheControl, elapsedMs, error: 'Response was not JSON', preview: body.slice(0, 200) }, null, 2));
  process.exit(1);
}
const pallets = Array.isArray(stock.pallets) ? stock.pallets : [];
const meters = pallets.flatMap(p => Array.isArray(p.lines) ? p.lines : []).reduce((sum, line) => sum + (Number(line.quantity) || 0), 0);
const noStore = /(?:^|,)\s*no-store\b/i.test(cacheControl);
const result = { ok: noStore, status: response.status, cacheControl, elapsedMs, source: stock.source, products: stock.products?.length ?? null, pallets: pallets.length, palletMeters: Math.round(meters * 10) / 10 };
console.log(JSON.stringify(result, null, 2));
if (!noStore) {
  console.error('Expected Cache-Control: no-store on the authenticated production response.');
  process.exitCode = 1;
}
