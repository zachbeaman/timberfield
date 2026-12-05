// Email building and delivery through the Resend REST API.
//
// Injection safety:
//  - Every visitor value is HTML-escaped before it goes into an HTML email,
//    and a separate plain-text version is sent alongside it.
//  - Visitor values never become raw email headers. Resend receives a JSON
//    body, the subject is built from a cleaned single-line value, and the
//    visitor's address goes only into `reply_to` after strict validation.
//  - "From" is always your own verified sender address, never the visitor's.

const RESEND_URL = 'https://api.resend.com/emails';

export function escapeHtml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/** Strips anything that could break out of a header value. */
export function headerSafe(value, max = 120) {
  return String(value ?? '')
    .replace(/[\u0000-\u001F\u007F-\u009F\u2028\u2029]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, max);
}

/** "Display Name <address>" with the display name quoted safely. */
export function formatFrom(name, address) {
  const safeName = headerSafe(name, 80).replace(/["<>\\,;:]/g, '');
  return safeName ? `${safeName} <${address}>` : address;
}

function formatDate(date, timeZone) {
  try {
    return new Intl.DateTimeFormat('en-US', {
      dateStyle: 'medium',
      timeStyle: 'short',
      timeZone,
      timeZoneName: 'short',
    }).format(date);
  } catch {
    return date.toISOString();
  }
}

const BRAND = {
  bg: '#F4F1E8',
  card: '#FFFFFF',
  ink: '#252624',
  heading: '#17251D',
  muted: '#6E7653',
  line: '#E7E3D6',
};

function row(label, valueHtml) {
  return `<tr>
      <td style="padding:10px 0;border-bottom:1px solid ${BRAND.line};width:150px;vertical-align:top;font:600 12px/1.4 Arial,sans-serif;letter-spacing:.06em;text-transform:uppercase;color:${BRAND.muted}">${label}</td>
      <td style="padding:10px 0;border-bottom:1px solid ${BRAND.line};vertical-align:top;font:400 15px/1.5 Arial,sans-serif;color:${BRAND.ink}">${valueHtml}</td>
    </tr>`;
}

function layout(title, innerHtml) {
  return `<!DOCTYPE html>
<html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${escapeHtml(title)}</title></head>
<body style="margin:0;padding:0;background:${BRAND.bg}">
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:${BRAND.bg};padding:24px 12px">
    <tr><td align="center">
      <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:600px;background:${BRAND.card};border:1px solid ${BRAND.line};border-radius:4px">
        <tr><td style="padding:28px 28px 8px">${innerHtml}</td></tr>
      </table>
    </td></tr>
  </table>
</body></html>`;
}

/** Email to the business with the visitor's submission. */
export function buildNotificationEmail(data, cfg, { submittedAt = new Date(), timeZone = 'America/Chicago' } = {}) {
  const subject = headerSafe(`${cfg.subjectPrefix}: ${data.name}`, 120);
  const when = formatDate(submittedAt, timeZone);
  const phoneDigits = data.phone.replace(/[^0-9+]/g, '');

  const rows = [
    row('Name', escapeHtml(data.name)),
    row('Email', `<a href="mailto:${encodeURIComponent(data.email).replace(/%40/g, '@')}" style="color:${BRAND.heading}">${escapeHtml(data.email)}</a>`),
    data.phone ? row('Phone', `<a href="tel:${escapeHtml(phoneDigits)}" style="color:${BRAND.heading}">${escapeHtml(data.phone)}</a>`) : '',
    data.location ? row('Property location', escapeHtml(data.location)) : '',
    data.service ? row('Service', escapeHtml(data.service)) : '',
  ].join('');

  const messageHtml = escapeHtml(data.message).replace(/\n/g, '<br>');

  const html = layout(subject, `
    <div style="font:600 12px/1 Arial,sans-serif;letter-spacing:.12em;text-transform:uppercase;color:${BRAND.muted}">${escapeHtml(cfg.siteName)} website</div>
    <h1 style="font:500 24px/1.25 Georgia,serif;color:${BRAND.heading};margin:10px 0 18px">New estimate request</h1>
    <table role="presentation" width="100%" cellpadding="0" cellspacing="0">${rows}</table>
    <div style="font:600 12px/1.4 Arial,sans-serif;letter-spacing:.06em;text-transform:uppercase;color:${BRAND.muted};margin:22px 0 8px">Message</div>
    <div style="font:400 15px/1.6 Arial,sans-serif;color:${BRAND.ink};white-space:normal;word-break:break-word">${messageHtml}</div>
    <p style="font:400 13px/1.5 Arial,sans-serif;color:${BRAND.muted};margin:26px 0 20px;padding-top:14px;border-top:1px solid ${BRAND.line}">
      Submitted ${escapeHtml(when)}. Reply to this email to respond directly to ${escapeHtml(data.name)}.
    </p>`);

  const text = [
    `New estimate request from the ${cfg.siteName} website`,
    '',
    `Name: ${data.name}`,
    `Email: ${data.email}`,
    data.phone ? `Phone: ${data.phone}` : null,
    data.location ? `Property location: ${data.location}` : null,
    data.service ? `Service: ${data.service}` : null,
    '',
    'Message:',
    data.message,
    '',
    `Submitted ${when}. Reply to this email to respond directly to the sender.`,
  ]
    .filter((l) => l !== null)
    .join('\n');

  return {
    from: formatFrom(cfg.fromName, cfg.fromEmail),
    to: cfg.toEmails,
    reply_to: data.email,
    subject,
    html,
    text,
  };
}

/**
 * Optional "we received your request" email to the visitor.
 * It deliberately contains NO visitor-supplied text, so the form can't be
 * used to send someone else a message written by a spammer.
 */
export function buildConfirmationEmail(visitorEmail, cfg) {
  const site = escapeHtml(cfg.siteName);
  const subject = headerSafe(`We received your request — ${cfg.siteName}`, 120);
  const html = layout(subject, `
    <h1 style="font:500 24px/1.25 Georgia,serif;color:${BRAND.heading};margin:0 0 16px">Thanks for reaching out.</h1>
    <p style="font:400 15px/1.6 Arial,sans-serif;color:${BRAND.ink};margin:0 0 14px">We've received your request and will get back to you soon.</p>
    <p style="font:400 15px/1.6 Arial,sans-serif;color:${BRAND.ink};margin:0 0 14px">If you have anything to add, such as photos of the property, just reply to this email.</p>
    <p style="font:400 15px/1.6 Arial,sans-serif;color:${BRAND.ink};margin:0 0 22px">— ${site}</p>
    <p style="font:400 12px/1.5 Arial,sans-serif;color:${BRAND.muted};margin:0 0 20px;padding-top:14px;border-top:1px solid ${BRAND.line}">You're receiving this because this address was entered in the contact form on our website. If that wasn't you, you can ignore this email.</p>`);
  const text = [
    'Thanks for reaching out.',
    '',
    "We've received your request and will get back to you soon.",
    'If you have anything to add, such as photos of the property, just reply to this email.',
    '',
    `— ${cfg.siteName}`,
    '',
    "You're receiving this because this address was entered in the contact form on our website. If that wasn't you, you can ignore this email.",
  ].join('\n');

  return {
    from: formatFrom(cfg.fromName, cfg.fromEmail),
    to: [visitorEmail],
    // Replies from the visitor go to the business inbox.
    reply_to: cfg.toEmails[0],
    subject,
    html,
    text,
  };
}

/** Sends one email through Resend. Throws on failure. */
export async function sendWithResend(payload, { apiKey, idempotencyKey, fetchImpl = fetch }) {
  const headers = {
    Authorization: `Bearer ${apiKey}`,
    'Content-Type': 'application/json',
  };
  if (idempotencyKey) headers['Idempotency-Key'] = idempotencyKey;

  const res = await fetchImpl(RESEND_URL, {
    method: 'POST',
    headers,
    body: JSON.stringify(payload),
    signal: AbortSignal.timeout(10000),
  });

  let data = null;
  try {
    data = await res.json();
  } catch {
    /* ignore */
  }
  if (!res.ok) {
    const msg = data && (data.message || data.name) ? `${data.name || ''} ${data.message || ''}`.trim() : `HTTP ${res.status}`;
    const err = new Error(`Resend error: ${msg}`);
    err.status = res.status;
    throw err;
  }
  return data; // { id }
}
