// Server-side validation and sanitization of form submissions.
// Never trust anything the browser sends: every field is type-checked,
// normalised, stripped of control characters and length-limited here.

// C0/C1 control characters, plus zero-width and bidi-override characters
// that can be used to disguise content. Tab and newline are handled separately.
const CONTROL_CHARS = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F-\u009F\u200B-\u200F\u202A-\u202E\u2060-\u2064\uFEFF]/g;
const LINE_BREAKS = /[\r\n\u0085\u2028\u2029]+/g;

// Deliberately strict: one @, no spaces, no quotes, no angle brackets,
// no commas or semicolons (which could add extra recipients), and a dotted domain.
const EMAIL_RE = /^[A-Za-z0-9.!#$%&'*+/=?^_`{|}~-]+@[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?(?:\.[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?)+$/;
const PHONE_RE = /^[0-9+().\-\s]{7,25}$/;

export const LIMITS = {
  name: { min: 2, max: 100 },
  email: { max: 254 },
  phone: { max: 25 },
  location: { max: 150 },
  service: { max: 80 },
  message: { min: 10, max: 5000 },
};

/** Single-line field: no line breaks, no control chars, collapsed whitespace. */
export function cleanLine(value) {
  if (typeof value !== 'string') return '';
  return value
    .normalize('NFC')
    .replace(CONTROL_CHARS, '')
    .replace(LINE_BREAKS, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/** Multi-line field: keeps newlines (normalised to \n), strips other control chars. */
export function cleanMultiline(value) {
  if (typeof value !== 'string') return '';
  return value
    .normalize('NFC')
    .replace(/\r\n?/g, '\n')
    .replace(/[\u0085\u2028\u2029]/g, '\n')
    .replace(CONTROL_CHARS, '')
    .replace(/\t/g, '    ')
    .replace(/[ ]+\n/g, '\n')
    .replace(/\n{4,}/g, '\n\n\n')
    .trim();
}

export function isValidEmail(email) {
  if (typeof email !== 'string' || email.length > LIMITS.email.max) return false;
  if (!EMAIL_RE.test(email)) return false;
  const [local] = email.split('@');
  if (local.length > 64 || local.startsWith('.') || local.endsWith('.') || local.includes('..')) return false;
  return true;
}

/**
 * Validates a raw request body.
 * Returns { ok: true, data } or { ok: false, errors: { field: message } }.
 * Honeypot / timing / Turnstile fields are returned separately in `meta`.
 */
export function validateSubmission(body, { allowedServices } = {}) {
  const errors = {};
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    return { ok: false, errors: { form: 'Invalid submission.' }, meta: {} };
  }

  // Raw single-line inputs must not contain line breaks at all. Rejecting
  // (instead of silently stripping) makes header-injection attempts fail loudly.
  for (const field of ['name', 'email', 'phone', 'location', 'service']) {
    if (typeof body[field] === 'string' && /[\r\n]/.test(body[field])) {
      errors[field] = 'This field cannot contain line breaks.';
    }
  }

  const name = cleanLine(body.name);
  const email = cleanLine(body.email).toLowerCase();
  const phone = cleanLine(body.phone);
  const location = cleanLine(body.location);
  const service = cleanLine(body.service);
  const message = cleanMultiline(body.message);

  if (!errors.name) {
    if (name.length < LIMITS.name.min) errors.name = 'Please enter your name.';
    else if (name.length > LIMITS.name.max) errors.name = `Please keep your name under ${LIMITS.name.max} characters.`;
  }

  if (!errors.email) {
    if (!email) errors.email = 'Please enter your email address.';
    else if (!isValidEmail(email)) errors.email = 'Please enter a valid email address.';
  }

  if (!errors.phone && phone) {
    if (phone.length > LIMITS.phone.max || !PHONE_RE.test(phone) || (phone.match(/\d/g) || []).length < 7) {
      errors.phone = 'Please enter a valid phone number, or leave it blank.';
    }
  }

  if (!errors.location && location.length > LIMITS.location.max) {
    errors.location = `Please keep the location under ${LIMITS.location.max} characters.`;
  }

  if (!errors.service && service) {
    if (service.length > LIMITS.service.max) errors.service = 'Please choose a service from the list.';
    else if (Array.isArray(allowedServices) && allowedServices.length && !allowedServices.includes(service)) {
      errors.service = 'Please choose a service from the list.';
    }
  }

  if (!message) errors.message = 'Please tell us a little about your project.';
  else if (message.length < LIMITS.message.min) errors.message = 'Please add a little more detail (at least 10 characters).';
  else if (message.length > LIMITS.message.max) errors.message = `Please keep your message under ${LIMITS.message.max} characters.`;

  const meta = {
    honeypot: typeof body.website === 'string' ? body.website : '',
    startedAt: Number(body.startedAt) || 0,
    turnstileToken: typeof body.turnstileToken === 'string' ? body.turnstileToken.slice(0, 2048) : '',
  };

  if (Object.keys(errors).length) return { ok: false, errors, meta };
  return { ok: true, data: { name, email, phone, location, service, message }, meta };
}
