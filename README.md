# Timberfield Land Co. website

- `index.html`: home page (bundled export from Claude Design).
- `estimate.html`: "Get a Free Estimate" page with the contact form, at `/estimate`.
- `api/`: Vercel Functions for the form (Resend + Cloudflare Turnstile + rate limiting).

Deploy on Vercel with framework preset **Other** and no build command.

**Setup, environment variables and reuse on other sites:** see [`docs/CONTACT_FORM.md`](docs/CONTACT_FORM.md).
