# Contact Form: Setup, Deployment and Reuse

A secure contact form for static sites on Vercel. Submissions go to a Vercel Function, are checked on the server, and are emailed through Resend. It uses no npm packages: everything runs on Node 20's built-in `fetch`.

---

## 1. What's in the repo

| Path | What it is |
|---|---|
| `estimate.html` | The "Get a Free Estimate" page with the form, styled to match the home page. Served at `/estimate`. |
| `assets/contact-form.js` | Front-end script: field checks, Turnstile widget, sends the form, shows success and error messages. Holds no keys. |
| `assets/timberfield-logo.png`, `assets/timberfield-logo-light.png` | Logo (transparent, and a light version for dark backgrounds). |
| `assets/favicon.png`, `assets/apple-touch-icon.png` | Browser tab and phone home-screen icons. |
| `api/contact.js` | `POST /api/contact`: the Vercel Function that handles submissions. |
| `api/form-config.js` | `GET /api/form-config`: returns only the public Turnstile site key. |
| `api/_lib/contact/` | The reusable core. The `_` prefix stops Vercel from turning these files into endpoints. |
| `vercel.json` | Redirects the old `Estimate.dc.html` and `Home.dc.html` links, clean URLs, security headers. |
| `.env.example` | Every environment variable, with examples. |
| `tests/contact.test.js` | 24 tests (`npm test`). |

`index.html` was not changed. Its seven "Get a Free Estimate" buttons point to `Estimate.dc.html`, and `vercel.json` redirects that address to `/estimate`.

---

## 2. How a submission is handled

In order, on the server (`api/_lib/contact/handler.js`):

1. **Method:** only `POST`.
2. **Configuration:** if a required variable is missing, the visitor gets a generic error and the log names the missing variable.
3. **Origin:** the browser's `Origin` must be in `ALLOWED_ORIGINS`. The deployment's own Vercel URL is allowed automatically, so previews work.
4. **Type and size:** JSON only, 16 KB maximum.
5. **Rate limit per IP:** 5 per 10 minutes by default, stored in Upstash Redis. IPs are hashed before storage.
6. **Validation and sanitization:**
   - Each field is type-checked and length-limited.
   - Text is Unicode-normalized.
   - Control, zero-width and bidi characters are removed.
   - Single-line fields containing line breaks are rejected, which blocks header injection.
   - Email addresses with commas, semicolons, quotes or `<>` are rejected, so the form can't add recipients.
7. **Honeypot and timing:** bots get a normal-looking success and nothing is sent. This is triggered by any of:
   - the hidden `website` field is filled in;
   - the form was submitted in under 3 seconds;
   - the page was open for more than 24 hours.
8. **Turnstile:** the token is checked with Cloudflare's Siteverify API using the secret key. In production, the token's hostname must match your domains and its action must be `contact`.
9. **Notification email:** sent through Resend.
   - **From** is always your verified sender.
   - **Reply-To** is the visitor's checked address.
   - **To** is `CONTACT_TO_EMAIL`.
   - Visitor text is HTML-escaped, and a plain-text version is sent too.
   - An idempotency key stops a double-click from sending twice.
10. **Optional confirmation to the visitor:**
    - It contains no visitor-written text, so spammers can't use it to message strangers.
    - It is limited to 3 per address per hour.
    - If it fails, the visitor's submission still succeeds.

Messages shown to visitors:

| Situation | HTTP | Message |
|---|---|---|
| Sent | 200 | Thanks — your request has been sent. We'll be in touch soon. |
| Field problems | 422 | Each field's own message, plus "Please check the highlighted fields…" |
| Turnstile failed | 403 | Asks them to complete the check again; the widget resets. |
| Too many requests | 429 | Asks them to wait a few minutes, and offers the email address. |
| Server or Resend error | 500/502 | Says the request was **not** sent and offers the email address. |
| No connection | n/a | Says the request was not sent; check the connection. |

---

## 3. Environment variables

Set these in **Vercel → Project → Settings → Environment Variables**. Use the Production and Preview columns as shown.

| Variable | Required | Secret | Production | Preview |
|---|---|---|---|---|
| `SITE_NAME` | yes | no | `Timberfield Land Co.` | same |
| `ALLOWED_ORIGINS` | yes (prod) | no | `https://timberfieldland.com,https://www.timberfieldland.com` | same (preview URLs are added automatically) |
| `RESEND_API_KEY` | yes | **yes** | sending-only key | same, or a separate key |
| `CONTACT_TO_EMAIL` | yes | no | `doug@timberfieldland.com` (comma-separate for several) | your own address for testing |
| `CONTACT_FROM_EMAIL` | yes | no | `forms@send.timberfieldland.com` | same |
| `CONTACT_FROM_NAME` | no | no | `Timberfield Website` | same |
| `CONTACT_CONFIRMATION_ENABLED` | no | no | `true` or `false` (default `false`) | same |
| `TURNSTILE_SITE_KEY` | yes | no (public) | real widget key | test key `1x00000000000000000000AA` |
| `TURNSTILE_SECRET_KEY` | yes | **yes** | real secret | test secret `1x0000000000000000000000000000000AA` |
| `UPSTASH_REDIS_REST_URL` | recommended | **yes** | set by the Upstash integration | same |
| `UPSTASH_REDIS_REST_TOKEN` | recommended | **yes** | set by the Upstash integration | same |

**Optional tuning:**

- `CONTACT_SUBJECT_PREFIX`: default `New estimate request`.
- `CONTACT_TIMEZONE`: default `America/Chicago`.
- `CONTACT_RATE_LIMIT_MAX`: default `5`.
- `CONTACT_RATE_LIMIT_WINDOW_SECONDS`: default `600`.
- `CONTACT_CONFIRMATION_LIMIT_MAX`: default `3`.
- `CONTACT_CONFIRMATION_LIMIT_WINDOW_SECONDS`: default `3600`.
- `CONTACT_MIN_SUBMIT_MS`: default `3000`.

**Other notes:**

- `KV_REST_API_URL` and `KV_REST_API_TOKEN` are accepted in place of the `UPSTASH_…` names, depending on how the integration names them.
- Without Upstash, the form still works, but the rate limit only counts within one server instance. Treat that as development only.
- Mark the secret variables as **Sensitive** in Vercel.

---

## 4. One-time setup

### 4a. Resend: verify a sending domain

1. In Resend, go to **Domains → Add Domain** and enter **`send.timberfieldland.com`**. A subdomain keeps Resend's records apart from Google Workspace's mail records on the main domain, so business email is unaffected.
2. Resend shows several DNS records: a DKIM TXT record, an SPF TXT record and an MX record for bounces. In **GoDaddy → My Products → DNS** for `timberfieldland.com`, add each one exactly as shown.
   - GoDaddy adds the domain to the **Name/Host** field for you. Enter only the part before `timberfieldland.com`. For example, `resend._domainkey.send`, not the full name.
   - Do **not** change the existing Google MX records or the root SPF record.
3. If the domain has no DMARC record yet, add a TXT record at `_dmarc` with `v=DMARC1; p=none; rua=mailto:doug@timberfieldland.com`. You can tighten it later.
4. Click **Verify** in Resend. DNS can take from a few minutes to a few hours.
5. Under **API Keys**, create a key with **Sending access** only, restricted to `send.timberfieldland.com`. Copy it into `RESEND_API_KEY`. It is shown only once.

### 4b. Cloudflare Turnstile: create a widget

1. In the Cloudflare dashboard, go to **Turnstile → Add widget**.
2. Name it `Timberfield contact form`. Add hostnames `timberfieldland.com` and `www.timberfieldland.com`. Mode: **Managed**.
3. Copy the **Site Key** into `TURNSTILE_SITE_KEY` and the **Secret Key** into `TURNSTILE_SECRET_KEY` (Production).
4. For Preview, use Cloudflare's test keys from the table above. They always pass, so preview deployments don't need their hostnames added.

### 4c. Upstash Redis: rate limiting

1. In Vercel, go to **Storage / Marketplace → Upstash → Redis → Create**. The free tier is enough. Connect it to this project.
2. The integration adds the REST URL and token variables. Nothing else is needed.
3. One database can serve all your sites: keys are namespaced by `SITE_NAME`.

### 4d. Vercel: deploy

1. **Add New → Project →** import `zachbeaman/timberfield`.
2. Framework preset: **Other**. Leave the build command and output directory empty.
3. Add the environment variables from section 3, then deploy.
4. **Domains:** add `timberfieldland.com` and `www.timberfieldland.com`, then add the A and CNAME records Vercel shows in GoDaddy DNS.

### 4e. Test before going live

- On the preview URL (test Turnstile keys, `CONTACT_TO_EMAIL` set to your own address), send a test request. Check that:
  - it arrives from your `send.` address;
  - pressing **Reply** goes to the visitor's address;
  - the confirmation arrives, if enabled.
- Submit 6 times quickly. The 6th should say to wait.
- In **Vercel → Logs**, check for `[contact]` warnings or errors.
- On production, send one real request after switching to the real Turnstile keys.

---

## 5. Local development

```bash
npm i -g vercel
vercel link
vercel env pull .env.local   # or copy .env.example to .env.local and fill it in
vercel dev                   # http://localhost:3000/estimate
npm test                     # runs the 24 tests; no network needed
```

`localhost:3000` is allowed as an origin outside production. Use the Turnstile test keys locally.

---

## 6. Reusing on another website

1. Copy `api/` (including `api/_lib/contact/`), `assets/contact-form.js`, `package.json`, `vercel.json` and `.env.example` into the new site's repo.
2. Build the form page from `estimate.html`:
   - keep the form's `id`s and field `name`s;
   - restyle with the CSS variables at the top of the page;
   - edit the service options;
   - change `data-fallback-email`.
3. In Vercel for the new project, set `SITE_NAME`, `ALLOWED_ORIGINS`, `CONTACT_TO_EMAIL`, `CONTACT_FROM_EMAIL` and `CONTACT_FROM_NAME`.
4. For each new domain:
   - verify a `send.` subdomain in Resend (an API key can be restricted per domain);
   - add the domain to a Turnstile widget (one widget can list several hostnames, or use one per site).
5. Point the Upstash integration at the new project, or reuse the same database.
6. Optionally change the email colors in `api/_lib/contact/email.js` (`BRAND`).

For a Next.js site, call the same core from a Route Handler:

```js
// app/api/contact/route.js
import { handleContact } from '@/lib/contact/handler.js';
export async function POST(request) {
  const body = await request.json().catch(() => null);
  const headers = Object.fromEntries(request.headers);
  const r = await handleContact({ method: 'POST', headers, body });
  return Response.json(r.body, { status: r.status, headers: r.headers });
}
```

---

## 7. Troubleshooting

| Symptom | Likely cause |
|---|---|
| "Something went wrong" on every submit | The Vercel logs name the missing variable (`missing environment variables: …`), or Resend rejected the send. Check the From domain is verified. |
| "This form can only be submitted from our website" | The domain isn't in `ALLOWED_ORIGINS`, or `www` versus non-`www` doesn't match. |
| Turnstile always fails in production | The site key and secret are from different widgets, or the domain isn't listed in the widget's hostnames. |
| Widget doesn't appear | An ad blocker, or `TURNSTILE_SITE_KEY` is unset (`/api/form-config` returns an empty key). |
| Emails land in spam | Finish DKIM, SPF and DMARC for the `send.` subdomain. Keep the From name consistent. |
