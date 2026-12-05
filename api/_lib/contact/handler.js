// Framework-agnostic contact form handler.
// api/contact.js adapts Vercel's req/res to this; a Next.js Route Handler or
// any other Node server can call handleContact() the same way.

import { loadConfig, missingSettings } from './config.js';
import { validateSubmission } from './validate.js';
import { verifyTurnstile } from './turnstile.js';
import { checkRateLimit, hashKey } from './rateLimit.js';
import { buildNotificationEmail, buildConfirmationEmail, sendWithResend } from './email.js';

export const MAX_BODY_BYTES = 16 * 1024;

export const MESSAGES = {
  success: "Thanks — your request has been sent. We'll be in touch soon.",
  validation: 'Please check the highlighted fields and try again.',
  turnstile: "We couldn't confirm you're a real person. Please complete the check again and resubmit.",
  rateLimited: "You've sent several requests in a short time. Please wait a few minutes and try again.",
  origin: 'This form can only be submitted from our website.',
  method: 'Method not allowed.',
  badRequest: 'Your submission could not be read. Please refresh the page and try again.',
  tooLarge: 'Your message is too long. Please shorten it and try again.',
  server: 'Sorry, something went wrong on our end and your request was not sent. Please try again in a moment.',
};

const json = (status, body, headers = {}) => ({
  status,
  body,
  headers: { 'Cache-Control': 'no-store', ...headers },
});

function header(headers, name) {
  const v = headers?.[name] ?? headers?.[name.toLowerCase()];
  return Array.isArray(v) ? v[0] : v || '';
}

export function clientIp(headers) {
  const candidates = [header(headers, 'x-real-ip'), header(headers, 'x-vercel-forwarded-for'), header(headers, 'x-forwarded-for')];
  for (const c of candidates) {
    const ip = String(c || '').split(',')[0].trim();
    if (ip) return ip.slice(0, 64);
  }
  return 'unknown';
}

function allowedOriginsFor(cfg, env) {
  const origins = new Set(cfg.allowedOrigins);
  // Vercel preview deployments get unique URLs; allow the deployment's own URLs.
  for (const v of [env.VERCEL_URL, env.VERCEL_BRANCH_URL]) {
    if (v) origins.add(`https://${String(v).toLowerCase()}`);
  }
  if (!cfg.isProduction) {
    origins.add('http://localhost:3000');
    origins.add('http://127.0.0.1:3000');
  }
  return origins;
}

/**
 * @param {object} req
 * @param {string} req.method
 * @param {object} req.headers  lower-cased header map
 * @param {any}    req.body     parsed JSON body (object) or raw string
 * @param {object} [deps]       { env, fetchImpl, now, log }
 * @returns {Promise<{status:number, body:object, headers:object}>}
 */
export async function handleContact(req, deps = {}) {
  const env = deps.env || process.env;
  const fetchImpl = deps.fetchImpl || fetch;
  const now = deps.now || Date.now;
  const log = deps.log || console;
  const cfg = loadConfig(env);

  // 1. Method
  if (req.method !== 'POST') {
    return json(405, { ok: false, message: MESSAGES.method }, { Allow: 'POST' });
  }

  // 2. Configuration
  const missing = missingSettings(cfg);
  if (missing.length) {
    log.error(`[contact] missing environment variables: ${missing.join(', ')}`);
    return json(500, { ok: false, message: MESSAGES.server });
  }

  // 3. Origin
  const origin = header(req.headers, 'origin').replace(/\/+$/, '').toLowerCase();
  const allowed = allowedOriginsFor(cfg, env);
  if (!origin ? cfg.isProduction : !allowed.has(origin)) {
    log.warn(`[contact] rejected origin: ${origin || '(none)'}`);
    return json(403, { ok: false, message: MESSAGES.origin });
  }

  // 4. Content type and size
  const contentType = header(req.headers, 'content-type').toLowerCase();
  if (!contentType.startsWith('application/json')) {
    return json(415, { ok: false, message: MESSAGES.badRequest });
  }
  const declaredLength = Number(header(req.headers, 'content-length')) || 0;
  let body = req.body;
  if (typeof body === 'string') {
    if (body.length > MAX_BODY_BYTES) return json(413, { ok: false, message: MESSAGES.tooLarge });
    try {
      body = JSON.parse(body);
    } catch {
      return json(400, { ok: false, message: MESSAGES.badRequest });
    }
  }
  if (declaredLength > MAX_BODY_BYTES || JSON.stringify(body ?? null).length > MAX_BODY_BYTES) {
    return json(413, { ok: false, message: MESSAGES.tooLarge });
  }

  const ip = clientIp(req.headers);

  // 5. Rate limit per IP (counts every attempt, including failed ones)
  const ipLimit = await checkRateLimit({
    cfg,
    bucket: 'ip',
    id: ip,
    max: cfg.rateLimitMax,
    windowSec: cfg.rateLimitWindowSec,
    fetchImpl,
  });
  if (!ipLimit.allowed) {
    log.warn('[contact] rate limited', { ipHash: hashKey(ip) });
    return json(429, { ok: false, message: MESSAGES.rateLimited }, { 'Retry-After': String(ipLimit.retryAfterSec) });
  }

  // 6. Validate and sanitize
  const result = validateSubmission(body);
  const meta = result.meta || {};

  // 7. Honeypot and timing. Bots get a normal-looking success so they learn nothing.
  const elapsed = meta.startedAt ? now() - meta.startedAt : 0;
  if (meta.honeypot || !meta.startedAt || elapsed < cfg.minSubmitMs || elapsed > 24 * 60 * 60 * 1000) {
    log.warn('[contact] honeypot/timing check tripped', { ipHash: hashKey(ip), honeypot: Boolean(meta.honeypot), elapsed });
    return json(200, { ok: true, message: MESSAGES.success });
  }

  if (!result.ok) {
    return json(422, { ok: false, message: MESSAGES.validation, fields: result.errors });
  }
  const data = result.data;

  // 8. Turnstile
  const expectedHostnames = cfg.isProduction
    ? [...allowed].map((o) => {
        try {
          return new URL(o).hostname;
        } catch {
          return '';
        }
      }).filter(Boolean)
    : []; // Preview/dev usually run on Cloudflare's test keys, which report a placeholder hostname.

  const turnstile = await verifyTurnstile({
    token: meta.turnstileToken,
    secret: cfg.turnstileSecretKey,
    remoteIp: ip !== 'unknown' ? ip : undefined,
    expectedHostnames,
    expectedAction: cfg.turnstileAction,
    fetchImpl,
  });
  if (!turnstile.success) {
    log.warn('[contact] turnstile failed', { reason: turnstile.reason });
    return json(403, { ok: false, message: MESSAGES.turnstile, code: 'turnstile' });
  }

  // 9. Send the notification to the business
  try {
    const email = buildNotificationEmail(data, cfg, { submittedAt: new Date(now()), timeZone: env.CONTACT_TIMEZONE || 'America/Chicago' });
    await sendWithResend(email, {
      apiKey: cfg.resendApiKey,
      idempotencyKey: `contact-${hashKey(cfg.siteName, data.email, data.message)}`,
      fetchImpl,
    });
  } catch (err) {
    log.error('[contact] notification email failed:', err.message);
    return json(502, { ok: false, message: MESSAGES.server });
  }

  // 10. Optional confirmation to the visitor. Never fails the request.
  if (cfg.confirmationEnabled) {
    try {
      const perAddress = await checkRateLimit({
        cfg,
        bucket: 'confirm',
        id: data.email,
        max: cfg.confirmationLimitMax,
        windowSec: cfg.confirmationLimitWindowSec,
        fetchImpl,
      });
      if (perAddress.allowed) {
        await sendWithResend(buildConfirmationEmail(data.email, cfg), {
          apiKey: cfg.resendApiKey,
          idempotencyKey: `confirm-${hashKey(cfg.siteName, data.email, data.message)}`,
          fetchImpl,
        });
      } else {
        log.warn('[contact] confirmation skipped: per-address limit reached');
      }
    } catch (err) {
      log.error('[contact] confirmation email failed:', err.message);
    }
  }

  return json(200, { ok: true, message: MESSAGES.success });
}
