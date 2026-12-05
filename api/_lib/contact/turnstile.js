// Cloudflare Turnstile server-side verification (Siteverify API).
// The secret key is only ever used here, on the server.

const SITEVERIFY_URL = 'https://challenges.cloudflare.com/turnstile/v0/siteverify';

/**
 * @returns {Promise<{ success: boolean, reason?: string }>}
 */
export async function verifyTurnstile({ token, secret, remoteIp, expectedHostnames = [], expectedAction, fetchImpl = fetch }) {
  if (!token) return { success: false, reason: 'missing-token' };
  if (token.length > 2048) return { success: false, reason: 'token-too-long' };

  const form = new URLSearchParams();
  form.set('secret', secret);
  form.set('response', token);
  if (remoteIp) form.set('remoteip', remoteIp);
  form.set('idempotency_key', crypto.randomUUID());

  let result;
  try {
    const res = await fetchImpl(SITEVERIFY_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: form,
      signal: AbortSignal.timeout(8000),
    });
    result = await res.json();
  } catch (err) {
    return { success: false, reason: 'siteverify-unreachable' };
  }

  if (!result || result.success !== true) {
    return { success: false, reason: (result && result['error-codes'] || []).join(',') || 'failed' };
  }

  // Make sure the token was issued for one of this site's own hostnames
  // and for this form, so a token from another site or form can't be reused here.
  if (expectedHostnames.length && !expectedHostnames.includes(String(result.hostname || '').toLowerCase())) {
    return { success: false, reason: 'hostname-mismatch' };
  }
  if (expectedAction && result.action && result.action !== expectedAction) {
    return { success: false, reason: 'action-mismatch' };
  }

  return { success: true };
}
