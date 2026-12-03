import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, beforeEach, test } from 'node:test';
import { NextRequest } from 'next/server';
import {
  checkConfiguredPassword,
  createToken,
  hashPassword,
  sessionSigningConfigured,
  verifyToken,
} from '../src/lib/auth.ts';
import { middleware } from '../src/middleware.ts';
import { POST as accessLogin } from '../src/app/api/auth/access/route.ts';
import { POST as adminLogin } from '../src/app/api/auth/admin/route.ts';
import { POST as customerLogin } from '../src/app/api/auth/customer/route.ts';

const ENV_KEYS = [
  'NODE_ENV', 'AUTH_SECRET', 'SITE_ACCESS_PASSWORD', 'ADMIN_PASSWORD',
  'SITE_ACCESS_PASSWORD_HASH', 'ADMIN_PASSWORD_HASH', 'ALLOW_DEV_PLACEHOLDERS',
  'MAINTENANCE_MODE', 'DATABASE_URL', 'TK_STORE_FILE',
];
const originalEnv = Object.fromEntries(ENV_KEYS.map((key) => [key, process.env[key]]));
const dataDir = mkdtempSync(path.join(tmpdir(), 'tk-auth-tests-'));
const storeFile = path.join(dataDir, 'must-not-be-written.json');
const TEST_SECRET = 'test-only-session-secret-with-more-than-32-characters';

beforeEach(() => {
  for (const key of ENV_KEYS) delete process.env[key];
  process.env.NODE_ENV = 'production';
  process.env.MAINTENANCE_MODE = 'true';
  process.env.TK_STORE_FILE = storeFile;
});

after(() => {
  for (const [key, value] of Object.entries(originalEnv)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  rmSync(dataDir, { recursive: true, force: true });
});

function signed(payload, secret = TEST_SECRET) {
  const encoded = Buffer.from(JSON.stringify(payload)).toString('base64url');
  return `${encoded}.${createHmac('sha256', secret).update(encoded).digest('base64url')}`;
}

function jsonRequest(body) {
  return new Request('https://tk.example/api/auth/access', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
}

function previewRequest(cookies = '', pathname = '/api/admin') {
  return new NextRequest(`https://tk.example${pathname}`, { headers: { cookie: cookies } });
}

test('production without a signing secret rejects forged sessions and never creates sessions', async () => {
  const forged = signed({ role: 'admin', exp: Math.floor(Date.now() / 1000) + 3600 }, '::::tk');
  assert.equal(sessionSigningConfigured(), false);
  assert.equal(await verifyToken(forged, 'admin'), null);
  await assert.rejects(createToken({ role: 'admin' }), /not configured/);
  const response = await middleware(previewRequest(`tk_admin=${forged}`));
  assert.equal(response.status, 503);
  assert.equal(response.headers.get('x-middleware-next'), null);
});

test('production rejects weak or whitespace secrets even with valid door passwords', async () => {
  process.env.SITE_ACCESS_PASSWORD = 'a-configured-preview-password';
  process.env.ADMIN_PASSWORD = 'a-configured-owner-password';
  for (const secret of ['', 'short', ' '.repeat(64)]) {
    process.env.AUTH_SECRET = secret;
    assert.equal(sessionSigningConfigured(), false);
    assert.equal(await verifyToken(signed({ role: 'admin', exp: Date.now() }), 'admin'), null);
    await assert.rejects(createToken({ role: 'access' }), /not configured/);
    assert.equal((await accessLogin(jsonRequest({ password: process.env.SITE_ACCESS_PASSWORD }))).status, 503);
    assert.equal((await adminLogin(jsonRequest({ password: process.env.ADMIN_PASSWORD }))).status, 503);
  }
});

test('customer login fails before any account write when production signing is unconfigured', async () => {
  const response = await customerLogin(jsonRequest({
    mode: 'register', name: 'Test customer', phone: '3215550100',
    email: 'customer@example.test', password: 'test-password',
  }));
  assert.equal(response.status, 503);
  assert.equal(response.headers.get('set-cookie'), null);
  assert.equal(existsSync(storeFile), false);
});

test('configured signing supports each role and rejects role confusion and tampering', async () => {
  process.env.AUTH_SECRET = TEST_SECRET;
  assert.equal(sessionSigningConfigured(), true);
  for (const role of ['access', 'admin', 'customer']) {
    const token = await createToken({ role, id: role === 'customer' ? 'cust-test' : undefined });
    assert.equal((await verifyToken(token, role))?.role, role);
    assert.equal(await verifyToken(token, role === 'admin' ? 'customer' : 'admin'), null);
    assert.equal(await verifyToken(`${token}.extra`, role), null);
    const [encoded] = token.split('.');
    assert.equal(await verifyToken(`${encoded}.invalid`, role), null);
  }
});

test('signed malformed and expired payloads are rejected by both validators', async () => {
  process.env.AUTH_SECRET = TEST_SECRET;
  const now = Math.floor(Date.now() / 1000);
  const invalidPayloads = [
    null, {}, { role: 'owner', exp: now + 3600 }, { role: 'admin' },
    { role: 'admin', exp: String(now + 3600) }, { role: 'admin', exp: now },
    { role: 'admin', exp: now - 1 }, { role: 'admin', exp: now + 0.5 },
  ];
  for (const payload of invalidPayloads) {
    const token = signed(payload);
    assert.equal(await verifyToken(token), null);
    assert.equal((await middleware(previewRequest(`tk_admin=${token}`))).status, 503);
  }
});

test('middleware accepts a valid admin cookie when an expired access cookie is also present', async () => {
  process.env.AUTH_SECRET = TEST_SECRET;
  const admin = await createToken({ role: 'admin' });
  const expired = signed({ role: 'access', exp: Math.floor(Date.now() / 1000) - 1 });
  const response = await middleware(previewRequest(`tk_access=${expired}; tk_admin=${admin}`));
  assert.equal(response.headers.get('x-middleware-next'), '1');
  assert.equal(response.headers.get('x-robots-tag'), 'noindex, nofollow');
  const customer = await createToken({ role: 'customer', id: 'cust-test' });
  assert.equal((await middleware(previewRequest(`tk_admin=${customer}`))).status, 503);
  assert.equal((await middleware(previewRequest(`tk_access=${admin}`))).status, 503);
});

test('configured passwords retain plain and hash support, with hashes taking precedence', async () => {
  process.env.AUTH_SECRET = TEST_SECRET;
  process.env.SITE_ACCESS_PASSWORD = 'test-preview-password';
  process.env.ADMIN_PASSWORD = 'test-owner-password';
  assert.deepEqual(checkConfiguredPassword('access', 'test-preview-password'), { ok: true, mode: 'env' });
  const preview = await accessLogin(jsonRequest({ password: 'test-preview-password' }));
  assert.equal(preview.status, 200);
  assert.equal((await verifyToken(preview.cookies.get('tk_access')?.value, 'access'))?.role, 'access');
  assert.match(preview.headers.get('set-cookie'), /HttpOnly/i);
  assert.match(preview.headers.get('set-cookie'), /Secure/i);

  process.env.ADMIN_PASSWORD_HASH = hashPassword('test-hashed-owner-password');
  assert.deepEqual(checkConfiguredPassword('admin', 'test-owner-password'), { ok: false, mode: 'wrong' });
  assert.equal((await adminLogin(jsonRequest({ password: 'test-owner-password' }))).status, 401);
  const owner = await adminLogin(jsonRequest({ password: 'test-hashed-owner-password' }));
  assert.equal(owner.status, 200);
  assert.equal((await verifyToken(owner.cookies.get('tk_admin')?.value, 'admin'))?.role, 'admin');
});

test('malformed login payloads return 400 instead of throwing', async () => {
  process.env.AUTH_SECRET = TEST_SECRET;
  for (const body of [null, {}, { password: 42 }, { password: 'x'.repeat(1025) }]) {
    assert.equal((await accessLogin(jsonRequest(body))).status, 400);
    assert.equal((await adminLogin(jsonRequest(body))).status, 400);
    assert.equal((await customerLogin(jsonRequest(body))).status, 400);
  }
});

test('development fallback remains local and production refuses development placeholders', async () => {
  process.env.ALLOW_DEV_PLACEHOLDERS = 'true';
  assert.deepEqual(checkConfiguredPassword('admin', 'dev-admin-only'), { ok: false, mode: 'locked' });
  process.env.NODE_ENV = 'development';
  assert.equal(sessionSigningConfigured(), true);
  assert.deepEqual(checkConfiguredPassword('admin', 'dev-admin-only'), { ok: true, mode: 'dev-placeholder' });
  const token = await createToken({ role: 'access' });
  assert.equal((await verifyToken(token, 'access'))?.role, 'access');
  assert.equal((await middleware(previewRequest(`tk_access=${token}`))).headers.get('x-middleware-next'), '1');
  process.env.NODE_ENV = 'production';
  assert.equal(await verifyToken(token, 'access'), null);
});
