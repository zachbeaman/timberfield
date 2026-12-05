import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';

import { handleContact, MESSAGES } from '../api/_lib/contact/handler.js';
import { validateSubmission, cleanLine } from '../api/_lib/contact/validate.js';
import { escapeHtml, buildNotificationEmail, buildConfirmationEmail, formatFrom } from '../api/_lib/contact/email.js';
import { loadConfig } from '../api/_lib/contact/config.js';
import { _resetMemoryLimiter } from '../api/_lib/contact/rateLimit.js';

const ORIGIN = 'https://timberfieldland.com';
const NOW = 1_800_000_000_000;

const ENV = {
  VERCEL_ENV: 'production',
  SITE_NAME: 'Timberfield Land Co.',
  ALLOWED_ORIGINS: `${ORIGIN},https://www.timberfieldland.com`,
  RESEND_API_KEY: 're_test',
  CONTACT_TO_EMAIL: 'owner@timberfieldland.com',
  CONTACT_FROM_EMAIL: 'forms@send.timberfieldland.com',
  CONTACT_FROM_NAME: 'Timberfield Website',
  TURNSTILE_SITE_KEY: 'site',
  TURNSTILE_SECRET_KEY: 'secret',
};

const silent = { log() {}, warn() {}, error() {} };

function body(overrides = {}) {
  return {
    name: 'Jane Landowner',
    email: 'jane@example.com',
    phone: '(262) 555-0100',
    location: 'Waukesha County',
    service: 'Forestry Mulching',
    message: 'About 5 acres of buckthorn to clear.',
    website: '',
    startedAt: NOW - 20_000,
    turnstileToken: 'tok',
    ...overrides,
  };
}

function req(b, headers = {}) {
  return {
    method: 'POST',
    headers: { origin: ORIGIN, 'content-type': 'application/json', 'x-real-ip': '203.0.113.9', ...headers },
    body: b,
  };
}

/** Fake fetch that records calls and answers Turnstile + Resend. */
function fakeFetch({ turnstile = { success: true, hostname: 'timberfieldland.com', action: 'contact' }, resendStatus = 200 } = {}) {
  const calls = [];
  const fn = async (url, init) => {
    calls.push({ url: String(url), init });
    if (String(url).includes('siteverify')) return new Response(JSON.stringify(turnstile), { status: 200 });
    if (String(url).includes('api.resend.com')) {
      return resendStatus === 200
        ? new Response(JSON.stringify({ id: 'email_1' }), { status: 200 })
        : new Response(JSON.stringify({ name: 'validation_error', message: 'bad' }), { status: resendStatus });
    }
    throw new Error('unexpected fetch ' + url);
  };
  fn.calls = calls;
  fn.resendPayloads = () => calls.filter((c) => c.url.includes('resend')).map((c) => JSON.parse(c.init.body));
  return fn;
}

const run = (r, f, env = ENV) => handleContact(r, { env, fetchImpl: f, now: () => NOW, log: silent });

beforeEach(() => _resetMemoryLimiter());

test('valid submission sends one email with visitor as Reply-To, not From', async () => {
  const f = fakeFetch();
  const res = await run(req(body()), f);
  assert.equal(res.status, 200);
  assert.equal(res.body.message, MESSAGES.success);
  const [email] = f.resendPayloads();
  assert.equal(email.from, 'Timberfield Website <forms@send.timberfieldland.com>');
  assert.equal(email.reply_to, 'jane@example.com');
  assert.deepEqual(email.to, ['owner@timberfieldland.com']);
  assert.ok(!email.from.includes('jane'));
  assert.equal(f.resendPayloads().length, 1, 'no confirmation unless enabled');
});

test('Resend API key is only sent to Resend and never returned', async () => {
  const f = fakeFetch();
  const res = await run(req(body()), f);
  const resendCall = f.calls.find((c) => c.url.includes('resend'));
  assert.equal(resendCall.init.headers.Authorization, 'Bearer re_test');
  assert.ok(!JSON.stringify(res).includes('re_test'));
  const tsCall = f.calls.find((c) => c.url.includes('siteverify'));
  assert.ok(!String(tsCall.init.body).includes('re_test'));
});

test('multiple recipients via comma-separated CONTACT_TO_EMAIL', async () => {
  const f = fakeFetch();
  await run(req(body()), f, { ...ENV, CONTACT_TO_EMAIL: 'a@x.com, b@x.com' });
  assert.deepEqual(f.resendPayloads()[0].to, ['a@x.com', 'b@x.com']);
});

test('optional confirmation email contains no visitor-written text', async () => {
  const f = fakeFetch();
  const res = await run(req(body({ name: 'BUY CHEAP PILLS', message: 'visit spam.example now please' })), f, {
    ...ENV,
    CONTACT_CONFIRMATION_ENABLED: 'true',
  });
  assert.equal(res.status, 200);
  const sent = f.resendPayloads();
  assert.equal(sent.length, 2);
  const confirm = sent[1];
  assert.deepEqual(confirm.to, ['jane@example.com']);
  assert.ok(!confirm.html.includes('PILLS') && !confirm.text.includes('PILLS'));
  assert.ok(!confirm.html.includes('spam.example'));
});

test('confirmation emails are limited per address', async () => {
  const env = { ...ENV, CONTACT_CONFIRMATION_ENABLED: 'true', CONTACT_RATE_LIMIT_MAX: '50' };
  let confirmations = 0;
  for (let i = 0; i < 5; i++) {
    const f = fakeFetch();
    await run(req(body({ message: `Message number ${i} for the land` }), { 'x-real-ip': `198.51.100.${i}` }), f, env);
    confirmations += f.resendPayloads().length - 1;
  }
  assert.equal(confirmations, 3);
});

test('HTML in fields is escaped in the email', async () => {
  const f = fakeFetch();
  await run(req(body({ name: '<img src=x onerror=alert(1)>', message: '<script>alert(1)</script> hello there' })), f);
  const { html, subject } = f.resendPayloads()[0];
  assert.ok(!html.includes('<script>'));
  assert.ok(!html.includes('<img src=x'));
  assert.ok(html.includes('&lt;script&gt;'));
  assert.ok(!/[\r\n]/.test(subject));
});

test('header injection via line breaks is rejected', async () => {
  for (const field of ['name', 'email', 'phone', 'location', 'service']) {
    const f = fakeFetch();
    const value = field === 'email' ? 'jane@example.com\r\nBcc: victim@example.com' : 'Jane\r\nBcc: victim@example.com';
    const res = await run(req(body({ [field]: value }), { 'x-real-ip': `10.0.0.${field.length}` }), f);
    assert.equal(res.status, 422, field);
    assert.ok(res.body.fields[field], field);
    assert.equal(f.resendPayloads().length, 0, field);
  }
});

test('email addresses that could add recipients are rejected', async () => {
  for (const email of ['a@x.com,b@y.com', 'a@x.com;b@y.com', '"Evil" <a@x.com>', 'no-at-sign', 'a@localhost']) {
    const r = validateSubmission(body({ email }));
    assert.equal(r.ok, false, email);
    assert.ok(r.errors.email, email);
  }
});

test('missing required fields return field errors', async () => {
  const res = await run(req(body({ name: '', email: '', message: 'short' })), fakeFetch());
  assert.equal(res.status, 422);
  assert.deepEqual(Object.keys(res.body.fields).sort(), ['email', 'message', 'name']);
});

test('overlong fields are rejected', async () => {
  const res = await run(req(body({ message: 'x'.repeat(5001) })), fakeFetch());
  assert.equal(res.status, 422);
  assert.ok(res.body.fields.message);
});

test('honeypot filled: fake success, nothing sent', async () => {
  const f = fakeFetch();
  const res = await run(req(body({ website: 'http://spam.example' })), f);
  assert.equal(res.status, 200);
  assert.equal(f.calls.length, 0);
});

test('submitted too fast: fake success, nothing sent', async () => {
  const f = fakeFetch();
  const res = await run(req(body({ startedAt: NOW - 500 })), f);
  assert.equal(res.status, 200);
  assert.equal(f.calls.length, 0);
});

test('failed Turnstile blocks sending', async () => {
  const f = fakeFetch({ turnstile: { success: false, 'error-codes': ['invalid-input-response'] } });
  const res = await run(req(body()), f);
  assert.equal(res.status, 403);
  assert.equal(res.body.code, 'turnstile');
  assert.equal(f.resendPayloads().length, 0);
});

test('Turnstile token from another hostname is rejected in production', async () => {
  const f = fakeFetch({ turnstile: { success: true, hostname: 'evil.example', action: 'contact' } });
  const res = await run(req(body()), f);
  assert.equal(res.status, 403);
});

test('missing Turnstile token is rejected', async () => {
  const f = fakeFetch();
  const res = await run(req(body({ turnstileToken: '' })), f);
  assert.equal(res.status, 403);
  assert.equal(f.calls.length, 0);
});

test('rate limit: 6th request from one IP in the window is refused', async () => {
  const statuses = [];
  for (let i = 0; i < 6; i++) statuses.push((await run(req(body()), fakeFetch())).status);
  assert.deepEqual(statuses, [200, 200, 200, 200, 200, 429]);
});

test('foreign origin is refused', async () => {
  const res = await run(req(body(), { origin: 'https://evil.example' }), fakeFetch());
  assert.equal(res.status, 403);
});

test('missing origin is refused in production', async () => {
  const r = req(body());
  delete r.headers.origin;
  const res = await run(r, fakeFetch());
  assert.equal(res.status, 403);
});

test('Vercel preview URL is allowed automatically', async () => {
  const env = { ...ENV, VERCEL_ENV: 'preview', VERCEL_URL: 'timberfield-abc123.vercel.app' };
  const f = fakeFetch({ turnstile: { success: true, hostname: 'example.com', action: 'contact' } });
  const res = await run(req(body(), { origin: 'https://timberfield-abc123.vercel.app' }), f, env);
  assert.equal(res.status, 200);
});

test('non-POST, non-JSON and oversized requests are refused', async () => {
  assert.equal((await run({ ...req(body()), method: 'GET' }, fakeFetch())).status, 405);
  assert.equal((await run(req(body(), { 'content-type': 'text/plain' }), fakeFetch())).status, 415);
  assert.equal((await run(req(body(), { 'content-length': '999999' }), fakeFetch())).status, 413);
});

test('missing configuration returns a generic error without details', async () => {
  const res = await run(req(body()), fakeFetch(), { ...ENV, RESEND_API_KEY: '' });
  assert.equal(res.status, 500);
  assert.ok(!JSON.stringify(res.body).includes('RESEND'));
});

test('Resend failure returns a clear error', async () => {
  const res = await run(req(body()), fakeFetch({ resendStatus: 422 }));
  assert.equal(res.status, 502);
  assert.equal(res.body.ok, false);
  assert.equal(res.body.message, MESSAGES.server);
});

test('sanitizers strip control and invisible characters', () => {
  assert.equal(cleanLine('  Jane\u0000\u200B  Doe\u202E '), 'Jane Doe');
  assert.equal(escapeHtml(`<a href="x">'&'</a>`), '&lt;a href=&quot;x&quot;&gt;&#39;&amp;&#39;&lt;/a&gt;');
  assert.equal(formatFrom('Evil" <x@y.com>, z', 'forms@a.com'), 'Evil x@y.com z <forms@a.com>');
});

test('notification and confirmation have text versions', () => {
  const cfg = loadConfig(ENV);
  const data = validateSubmission(body()).data;
  const n = buildNotificationEmail(data, cfg, { submittedAt: new Date(NOW) });
  assert.ok(n.text.includes('Jane Landowner') && n.text.includes('5 acres'));
  const c = buildConfirmationEmail('jane@example.com', cfg);
  assert.equal(c.reply_to, 'owner@timberfieldland.com');
  assert.ok(c.text.length > 0);
});
