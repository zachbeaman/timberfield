// Reads all contact-form settings from environment variables.
// Nothing in this file is ever sent to the browser except the values
// returned by publicConfig() (the Turnstile site key, which is public by design).

const bool = (v, fallback = false) => {
  if (v === undefined || v === null || v === '') return fallback;
  return ['1', 'true', 'yes', 'on'].includes(String(v).trim().toLowerCase());
};

const list = (v) =>
  String(v || '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);

const int = (v, fallback) => {
  const n = Number.parseInt(v, 10);
  return Number.isFinite(n) && n > 0 ? n : fallback;
};

export function loadConfig(env = process.env) {
  const siteName = (env.SITE_NAME || 'Website').trim();
  const isProduction = env.VERCEL_ENV === 'production' || env.NODE_ENV === 'production';

  return {
    siteName,
    isProduction,

    // Email
    resendApiKey: env.RESEND_API_KEY || '',
    toEmails: list(env.CONTACT_TO_EMAIL),
    fromEmail: (env.CONTACT_FROM_EMAIL || '').trim(),
    fromName: (env.CONTACT_FROM_NAME || siteName).trim(),
    confirmationEnabled: bool(env.CONTACT_CONFIRMATION_ENABLED, false),
    subjectPrefix: (env.CONTACT_SUBJECT_PREFIX || 'New estimate request').trim(),

    // Request origin checks
    allowedOrigins: list(env.ALLOWED_ORIGINS).map((o) => o.replace(/\/+$/, '').toLowerCase()),

    // Turnstile
    turnstileSiteKey: env.TURNSTILE_SITE_KEY || '',
    turnstileSecretKey: env.TURNSTILE_SECRET_KEY || '',
    turnstileAction: 'contact',

    // Rate limiting (Upstash Redis REST). Vercel's Upstash integration may
    // name these KV_REST_API_URL / KV_REST_API_TOKEN, so both are accepted.
    redisUrl: env.UPSTASH_REDIS_REST_URL || env.KV_REST_API_URL || '',
    redisToken: env.UPSTASH_REDIS_REST_TOKEN || env.KV_REST_API_TOKEN || '',
    rateLimitMax: int(env.CONTACT_RATE_LIMIT_MAX, 5),
    rateLimitWindowSec: int(env.CONTACT_RATE_LIMIT_WINDOW_SECONDS, 600),
    confirmationLimitMax: int(env.CONTACT_CONFIRMATION_LIMIT_MAX, 3),
    confirmationLimitWindowSec: int(env.CONTACT_CONFIRMATION_LIMIT_WINDOW_SECONDS, 3600),

    // Honeypot timing: submissions faster than this are treated as bots.
    minSubmitMs: int(env.CONTACT_MIN_SUBMIT_MS, 3000),
  };
}

/** Returns the names of required settings that are missing. */
export function missingSettings(cfg) {
  const missing = [];
  if (!cfg.resendApiKey) missing.push('RESEND_API_KEY');
  if (cfg.toEmails.length === 0) missing.push('CONTACT_TO_EMAIL');
  if (!cfg.fromEmail) missing.push('CONTACT_FROM_EMAIL');
  if (!cfg.turnstileSecretKey) missing.push('TURNSTILE_SECRET_KEY');
  if (!cfg.turnstileSiteKey) missing.push('TURNSTILE_SITE_KEY');
  if (cfg.isProduction && cfg.allowedOrigins.length === 0) missing.push('ALLOWED_ORIGINS');
  return missing;
}

/** The only settings that may be exposed to the browser. */
export function publicConfig(cfg) {
  return { turnstileSiteKey: cfg.turnstileSiteKey };
}
