import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { request as httpRequest } from 'node:http';
import { createServer } from 'node:net';
import { once } from 'node:events';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';
import { readFile } from 'node:fs/promises';

const projectRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const password = 'stockflow-unit-test-password';
let child;
let port;
let stderr = '';

function call(path, { method = 'GET', body, headers = {} } = {}) {
  return new Promise((resolveCall, reject) => {
    const req = httpRequest({ hostname: '127.0.0.1', port, path, method, headers }, (res) => {
      const chunks = [];
      res.on('data', (chunk) => chunks.push(chunk));
      res.on('end', () => resolveCall({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks).toString('utf8') }));
    });
    req.on('error', reject);
    if (body) req.write(body);
    req.end();
  });
}

before(async () => {
  const reservation = createServer();
  reservation.listen(0, '127.0.0.1');
  await once(reservation, 'listening');
  port = reservation.address().port;
  await new Promise((resolveClose, reject) => reservation.close((error) => error ? reject(error) : resolveClose()));

  child = spawn(process.execPath, ['server.mjs'], {
    cwd: projectRoot,
    env: { ...process.env, PORT: String(port), SITE_PASSWORD: password, VITE_SENTRY_DSN: 'https://public@example.ingest.sentry.io/12345', NODE_ENV: 'test', MANUS_API_URL: '', MANUS_API_KEY: '' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  child.stderr.setEncoding('utf8');
  child.stderr.on('data', (chunk) => { stderr += chunk; });

  let ready = false;
  for (let attempt = 0; attempt < 50; attempt += 1) {
    if (child.exitCode !== null) break;
    try {
      const response = await call('/healthz');
      if (response.status === 200) { ready = true; break; }
    } catch {}
    await delay(100);
  }
  assert.equal(ready, true, `Local server did not become ready. stderr: ${stderr}`);
});

after(async () => {
  if (child && child.exitCode === null) {
    child.kill('SIGTERM');
    let timeout;
    await Promise.race([
      once(child, 'exit'),
      new Promise((resolveTimeout) => { timeout = setTimeout(resolveTimeout, 3000); }),
    ]);
    clearTimeout(timeout);
  }
});

test('correct password issues a session cookie and authorizes status checks', async () => {
  const body = new URLSearchParams({ password, next: '/' }).toString();
  const login = await call('/login', {
    method: 'POST',
    body,
    headers: { 'Content-Type': 'application/x-www-form-urlencoded', 'Content-Length': Buffer.byteLength(body) },
  });

  assert.equal(login.status, 303, `Expected login route redirect; got ${login.status}: ${login.body.slice(0, 160)}`);
  const setCookie = String(login.headers['set-cookie']?.[0] || '');
  assert.match(setCookie, /;\s*Secure/i, 'Session cookie should be Secure');
  assert.match(setCookie, /;\s*SameSite=None/i, 'Session cookie should work in cross-site Preview iframes');
  const cookie = setCookie.split(';')[0];
  assert.match(cookie, /^sf_session=.+/, 'Successful login should issue sf_session');

  const status = await call('/auth/status', { headers: { Cookie: cookie } });
  assert.equal(status.status, 204, `Issued cookie should authorize /auth/status; got ${status.status}`);
});

test('public runtime client config exposes only the Sentry browser DSN without authentication', async () => {
  const response = await call('/client-config');
  assert.equal(response.status, 200);
  assert.match(response.headers['content-type'] || '', /application\/json/);
  assert.equal(response.headers['cache-control'], 'no-store');
  assert.deepEqual(JSON.parse(response.body), { sentryDsn: 'https://public@example.ingest.sentry.io/12345' });
  assert.doesNotMatch(response.body, /stockflow-unit-test-password|MANUS_API_KEY/);
});

test('wrong password is rejected by the login route, not the API auth gate', async () => {
  const body = new URLSearchParams({ password: 'incorrect-unit-test-password', next: '/' }).toString();
  const response = await call('/login', {
    method: 'POST',
    body,
    headers: { 'Content-Type': 'application/x-www-form-urlencoded', 'Content-Length': Buffer.byteLength(body) },
  });

  assert.equal(response.status, 401);
  assert.match(response.headers['content-type'] || '', /text\/html/);
  assert.match(response.body, /كلمة المرور غير صحيحة/);
  assert.doesNotMatch(response.body, /"error":"unauthorized"/);
});

test('unauthenticated API requests are rejected separately', async () => {
  const response = await call('/stock.json');
  assert.equal(response.status, 401);
  assert.match(response.body, /"error":"unauthorized"/);
});

test('authenticated local inventory reads use the bundled snapshot without platform storage credentials', async () => {
  const body = new URLSearchParams({ password, next: '/' }).toString();
  const login = await call('/login', {
    method: 'POST', body,
    headers: { 'Content-Type': 'application/x-www-form-urlencoded', 'Content-Length': Buffer.byteLength(body) },
  });
  const cookie = String(login.headers['set-cookie']?.[0] || '').split(';')[0];
  const response = await call('/stock.json', { headers: { Cookie: cookie } });
  const data = JSON.parse(response.body);
  const snapshot = JSON.parse(await readFile(resolve(projectRoot, 'public', 'stock.json'), 'utf8'));
  assert.equal(response.status, 200);
  assert.equal(response.headers['x-inventory-source'], 'local-snapshot');
  assert.equal(data.products.length, snapshot.products.length);
  assert.equal(data.pallets.length, snapshot.pallets.length);
  assert.ok(data.products.length > 0 && data.pallets.length > 0, 'snapshot must contain inventory');
});
