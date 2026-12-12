import test from 'node:test';
import assert from 'node:assert/strict';
import { validateUrl, probe } from './monitor.js';

test('accepts a standard public HTTPS URL', () => {
  const url = validateUrl('https://example.com/status');
  assert.equal(url.hostname, 'example.com');
  assert.equal(url.pathname, '/status');
});

test('accepts an HTTPS URL with a path and query string', () => {
  const url = validateUrl('https://api.example.com/health?format=json');
  assert.equal(url.hostname, 'api.example.com');
  assert.equal(url.pathname, '/health');
  assert.equal(url.search, '?format=json');
});

test('rejects an HTTP URL', () => {
  assert.throws(() => validateUrl('http://example.com'));
});

test('rejects an FTP URL', () => {
  assert.throws(() => validateUrl('ftp://example.com'));
});

test('rejects a file URL', () => {
  assert.throws(() => validateUrl('file:///etc/passwd'));
});

test('rejects a URL with embedded credentials (username)', () => {
  assert.throws(() => validateUrl('https://user@example.com'));
});

test('rejects a URL with embedded credentials (username:password)', () => {
  assert.throws(() => validateUrl('https://user:pass@example.com'));
});

test('rejects an HTTPS URL on a non-443 port', () => {
  assert.throws(() => validateUrl('https://example.com:8443'));
});

test('rejects an IPv6 literal URL (loopback)', () => {
  assert.throws(() => validateUrl('https://[::1]/'));
});

test('rejects a loopback IPv4 literal URL', () => {
  assert.throws(() => validateUrl('https://127.0.0.1'));
});

test('rejects a private RFC-1918 IPv4 literal URL', () => {
  assert.throws(() => validateUrl('https://192.168.1.1'));
  assert.throws(() => validateUrl('https://10.0.0.1'));
  assert.throws(() => validateUrl('https://172.16.0.1'));
});

test('rejects a link-local IPv4 literal (cloud metadata endpoint)', () => {
  assert.throws(() => validateUrl('https://169.254.169.254'));
});

test('rejects an empty string', () => {
  assert.throws(() => validateUrl(''));
});

test('rejects a plain string that is not a URL', () => {
  assert.throws(() => validateUrl('not a URL'));
});

test('rejects null input', () => {
  assert.throws(() => validateUrl(null));
});

test('rejects a number input', () => {
  assert.throws(() => validateUrl(42));
});

test('rejects a URL that exceeds 2048 characters', () => {
  assert.throws(() => validateUrl(`https://example.com/${'a'.repeat(2_050)}`));
});

test('probe returns a safe failure result for loopback IPv4', async () => {
  const result = await probe('https://127.0.0.1');
  assert.equal(result.up, false);
  assert.equal(result.status, 0);
  assert.equal(typeof result.latency, 'number');
  assert.ok(result.latency >= 0);
});

test('probe returns up:false for a reserved documentation IP (RFC 5737)', async () => {
  const result = await probe('https://192.0.2.1');
  assert.equal(result.up, false);
  assert.equal(result.status, 0);
});

test('probe returns up:false for a private RFC-1918 address', async () => {
  const result = await probe('https://10.0.0.1');
  assert.equal(result.up, false);
  assert.equal(result.status, 0);
});

test('probe returns up:false for a link-local address (cloud metadata range)', async () => {
  const result = await probe('https://169.254.169.254');
  assert.equal(result.up, false);
  assert.equal(result.status, 0);
});

test('probe returns up:false and status:0 for a guaranteed NXDOMAIN', async () => {
  // .invalid TLD is reserved by RFC 2606 and must never resolve.
  const result = await probe('https://cloudpulse-test.this-will-never-resolve.invalid');
  assert.equal(result.up, false);
  assert.equal(result.status, 0);
  assert.equal(typeof result.latency, 'number');
});

test('probe result always has the required shape', async () => {
  const result = await probe('https://cloudpulse-test.this-will-never-resolve.invalid');
  assert.ok(Object.prototype.hasOwnProperty.call(result, 'up'));
  assert.ok(Object.prototype.hasOwnProperty.call(result, 'latency'));
  assert.ok(Object.prototype.hasOwnProperty.call(result, 'status'));
  assert.equal(typeof result.up, 'boolean');
  assert.equal(typeof result.latency, 'number');
  assert.equal(typeof result.status, 'number');
});
