// Vercel Function: POST /api/contact
// All logic lives in lib/contact so it can be reused on other sites.
import { handleContact } from './_lib/contact/handler.js';

export default async function handler(req, res) {
  let result;
  try {
    result = await handleContact({ method: req.method, headers: req.headers, body: req.body });
  } catch (err) {
    // Body parsing errors and anything unexpected end up here.
    console.error('[contact] unhandled error:', err && err.message);
    result = {
      status: err && err.statusCode === 400 ? 400 : 500,
      body: { ok: false, message: 'Sorry, something went wrong and your request was not sent. Please try again in a moment.' },
      headers: { 'Cache-Control': 'no-store' },
    };
  }
  for (const [k, v] of Object.entries(result.headers || {})) res.setHeader(k, v);
  res.status(result.status).json(result.body);
}
