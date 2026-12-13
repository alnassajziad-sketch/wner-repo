import test from 'node:test';
import assert from 'node:assert/strict';
import { normalizeSentryDsn } from './sentryDsn.mjs';

test('accepts a standard Sentry HTTPS DSN', () => {
  const dsn = 'https://public@example.ingest.sentry.io/12345';
  assert.equal(normalizeSentryDsn(dsn), dsn);
});

test('accepts a DSN hosted under a path prefix', () => {
  const dsn = 'https://public@errors.example.com/sentry/42';
  assert.equal(normalizeSentryDsn(dsn), dsn);
});

test('rejects numeric project identifiers that are not a DSN', () => {
  assert.equal(normalizeSentryDsn('3891'), '');
});

test('rejects missing key, non-HTTPS, and missing project id', () => {
  assert.equal(normalizeSentryDsn('https://example.com/12345'), '');
  assert.equal(normalizeSentryDsn('http://public@example.com/12345'), '');
  assert.equal(normalizeSentryDsn('https://public@example.com/project'), '');
});

test('rejects query strings, fragments, credentials, whitespace, and non-strings', () => {
  assert.equal(normalizeSentryDsn('https://public@example.com/12345?x=1'), '');
  assert.equal(normalizeSentryDsn('https://public@example.com/12345#fragment'), '');
  assert.equal(normalizeSentryDsn('https://public:password@example.com/12345'), '');
  assert.equal(normalizeSentryDsn('  https://public@example.com/12345 extra  '), '');
  assert.equal(normalizeSentryDsn(undefined), '');
});
