/* Double opt-in for reply alerts.
   GET  = confirmation page (mail scanners must not be able to subscribe).
   POST = turns reply alerts on for the comment's email address. */
import { readTextCapped, type Env } from '../../../server/shared';
type Ctx = { request: Request; env: Env };

const HEADERS = {
  'content-type': 'text/html; charset=utf-8',
  'cache-control': 'no-store',
  'x-content-type-options': 'nosniff',
  'x-frame-options': 'DENY',
  'referrer-policy': 'no-referrer',
  'content-security-policy': "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'",
};

const shell = (title: string, body: string) => `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex"><title>${title}</title></head>
  <body style="margin:0;background:#f5f5f4;font-family:system-ui,Segoe UI,Arial,sans-serif;color:#111">
  <main style="max-width:520px;margin:15vh auto;padding:32px 24px;background:#fff;border-radius:12px">
  <h1 style="margin:0 0 12px;font-size:22px">${title}</h1>${body}
  <a href="/" style="display:inline-block;margin-top:20px;color:#111;font-weight:600">Back to the site</a></main></body></html>`;

const page = (title: string, body: string, status = 200) =>
  new Response(shell(title, body), { status, headers: HEADERS });

const TOKEN = /^[a-f0-9]{36}$/;

const confirm = (token: string) => page(
  'Turn on reply alerts?',
  `<p style="margin:0 0 20px;line-height:1.6">You will get one email when someone replies in a conversation you joined. You can stop them at any time.</p>
   <form method="post" action="/api/comments/confirm">
     <input type="hidden" name="t" value="${token}">
     <button type="submit" style="min-height:44px;padding:0 22px;border:0;border-radius:999px;background:#111;color:#fff;font:inherit;font-weight:600;cursor:pointer">Turn on reply alerts</button>
   </form>`,
);

const done = () => page('Reply alerts are on', '<p style="margin:0;line-height:1.6">You will get an email when someone replies. Each email has a one-click unsubscribe link.</p>');
const bad = () => page('Link not recognised', '<p style="margin:0;line-height:1.6">This confirmation link looks incomplete. Nothing was changed.</p>', 400);

async function run(request: Request, env: Env) {
  const url = new URL(request.url);
  let token = url.searchParams.get('t') ?? '';
  if (!token) {
    const type = request.headers.get('content-type') ?? '';
    if (/^application\/x-www-form-urlencoded\b/i.test(type)) {
      const body = await readTextCapped(request, 4096);
      if (body === null) return bad();
      token = new URLSearchParams(body).get('t') ?? '';
    }
  }
  if (!TOKEN.test(token)) return bad();
  if (request.method !== 'POST') return confirm(token);
  if (!env.DB) return bad();
  const row = await env.DB.prepare(`SELECT email FROM comments WHERE unsub_token = ?`).bind(token).first();
  if (!row?.email) return bad();
  await env.DB.prepare(`UPDATE comments SET notify = 1 WHERE lower(email) = lower(?)`).bind(row.email).run();
  return done();
}

export const onRequestGet = ({ request, env }: Ctx) => run(request, env);
export const onRequestPost = ({ request, env }: Ctx) => run(request, env);
