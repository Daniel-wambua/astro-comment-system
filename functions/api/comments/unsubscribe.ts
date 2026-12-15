/* One-click "stop these emails". Turns reply alerts off for every comment written with the
   same email address. GET = the link in the email, POST = mail apps' automatic one-click. */
import type { Env } from '../../../server/shared';
type Ctx = { request: Request; env: Env };

const page = (title: string, text: string, status = 200) =>
  new Response(`<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex"><title>${title}</title></head>
  <body style="margin:0;background:#f5f5f4;font-family:system-ui,Segoe UI,Arial,sans-serif;color:#111">
  <main style="max-width:520px;margin:15vh auto;padding:32px 24px;background:#fff;border-radius:12px">
  <h1 style="margin:0 0 12px;font-size:22px">${title}</h1><p style="margin:0 0 20px;line-height:1.6">${text}</p>
  <a href="/" style="color:#111;font-weight:600">Back to the site</a></main></body></html>`,
  { status, headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' } });

async function unsubscribe(request: Request, env: Env) {
  const t = new URL(request.url).searchParams.get('t') ?? '';
  if (!env.DB || !/^[a-f0-9]{36}$/.test(t)) return page('Link not recognised', 'This unsubscribe link looks incomplete. Nothing was changed.', 400);
  const row = await env.DB.prepare(`SELECT email FROM comments WHERE unsub_token = ?`).bind(t).first();
  if (row?.email) await env.DB.prepare(`UPDATE comments SET notify = 0 WHERE lower(email) = lower(?)`).bind(row.email).run();
  return page('You won’t get any more emails', 'Reply alerts are off for your email address. Your comments stay published.');
}

export const onRequestGet = ({ request, env }: Ctx) => unsubscribe(request, env);
export const onRequestPost = ({ request, env }: Ctx) => unsubscribe(request, env);
