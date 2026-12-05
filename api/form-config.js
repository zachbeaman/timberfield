// Vercel Function: GET /api/form-config
// Returns only the public settings the form needs (the Turnstile site key),
// so no key is hard-coded in the page and each site can reuse the same page code.
import { loadConfig, publicConfig } from './_lib/contact/config.js';

export default function handler(req, res) {
  if (req.method !== 'GET') {
    res.setHeader('Allow', 'GET');
    return res.status(405).json({ ok: false });
  }
  res.setHeader('Cache-Control', 'public, max-age=300');
  res.status(200).json(publicConfig(loadConfig()));
}
