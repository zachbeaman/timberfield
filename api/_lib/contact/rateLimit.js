// Fixed-window rate limiting.
//
// Production: Upstash Redis over its REST API (no SDK needed). Vercel Functions
// don't share memory between instances, so a shared store is required for a
// limit that actually holds.
//
// Fallback: if Redis isn't configured, an in-memory limiter is used. It only
// counts requests that reach the same warm instance, so treat it as a
// development convenience, not protection. A warning is logged.

import { createHash } from 'node:crypto';

const memory = new Map();
let warned = false;

/** Hash identifiers so raw IPs and email addresses are never stored. */
export function hashKey(...parts) {
  return createHash('sha256').update(parts.join('|')).digest('hex').slice(0, 32);
}

async function redisIncr({ url, token, key, windowSec, fetchImpl }) {
  const res = await fetchImpl(`${url.replace(/\/+$/, '')}/pipeline`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify([
      ['INCR', key],
      ['EXPIRE', key, String(windowSec), 'NX'],
    ]),
    signal: AbortSignal.timeout(4000),
  });
  if (!res.ok) throw new Error(`Upstash HTTP ${res.status}`);
  const data = await res.json();
  const count = Number(data?.[0]?.result);
  if (!Number.isFinite(count)) throw new Error('Upstash: unexpected response');
  return count;
}

function memoryIncr(key, windowSec) {
  const now = Date.now();
  const entry = memory.get(key);
  if (!entry || entry.resetAt <= now) {
    memory.set(key, { count: 1, resetAt: now + windowSec * 1000 });
    return 1;
  }
  entry.count += 1;
  return entry.count;
}

/**
 * @returns {Promise<{ allowed: boolean, count: number, limit: number, retryAfterSec: number }>}
 */
export async function checkRateLimit({ cfg, bucket, id, max, windowSec, fetchImpl = fetch }) {
  const key = `contact:${hashKey(cfg.siteName)}:${bucket}:${hashKey(bucket, id)}`;
  let count;

  if (cfg.redisUrl && cfg.redisToken) {
    try {
      count = await redisIncr({ url: cfg.redisUrl, token: cfg.redisToken, key, windowSec, fetchImpl });
    } catch (err) {
      // If Redis is down, fail open (still protected by Turnstile + honeypot)
      // rather than blocking every real customer.
      console.error('[contact] rate limit store unavailable:', err.message);
      count = memoryIncr(key, windowSec);
    }
  } else {
    if (!warned) {
      console.warn('[contact] Upstash Redis is not configured; using per-instance in-memory rate limiting.');
      warned = true;
    }
    count = memoryIncr(key, windowSec);
  }

  return { allowed: count <= max, count, limit: max, retryAfterSec: windowSec };
}

/** Test helper. */
export function _resetMemoryLimiter() {
  memory.clear();
}
