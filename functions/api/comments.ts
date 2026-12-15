/* Public comments API (Cloudflare Pages Function, backed by D1).
   GET  /api/comments?post=<slug>  → published comments for a post
   POST /api/comments              → a new comment or reply
   Spam protection without a captcha: a hidden honeypot field, a minimum time on the page,
   a three-link limit and a rate limit per (hashed) IP address. */
import { json, LIMITS, type Ctx } from '../../server/shared';
import { mailOn, mailOwner, newToken, sendReplyAlerts } from '../../server/mail';

const SLUG = /^[a-z0-9][a-z0-9-/]{0,150}$/;

async function hashIp(ip: string) {
  const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(`astro-d1-comments:${ip}`));
  return [...new Uint8Array(buf)].slice(0, 12).map((b) => b.toString(16).padStart(2, '0')).join('');
}

export async function onRequestGet({ request, env }: Ctx) {
  if (!env.DB) return json({ error: 'Comments are not set up yet (no D1 binding called DB).' }, 503);
  const post = new URL(request.url).searchParams.get('post') ?? '';
  if (!SLUG.test(post)) return json({ error: 'Unknown post.' }, 400);
  const { results } = await env.DB.prepare(
    `SELECT id, parent_id, name, body, is_author, created_at
       FROM comments WHERE post = ? AND status = 'approved'
       ORDER BY created_at ASC, id ASC LIMIT 500`,
  ).bind(post).all();
  // `notify` tells the page whether to offer "email me about replies".
  return json({ comments: results, notify: mailOn(env) });
}

export async function onRequestPost({ request, env, waitUntil }: Ctx) {
  if (!env.DB) return json({ error: 'Comments are not set up yet (no D1 binding called DB).' }, 503);

  let data: Record<string, unknown>;
  try { data = await request.json(); } catch { return json({ error: 'Something went wrong. Please try again.' }, 400); }

  const post = String(data.post ?? '');
  const name = String(data.name ?? '').trim();
  const email = String(data.email ?? '').trim();
  const body = String(data.body ?? '').trim();
  const honeypot = String(data.website ?? '');
  const elapsed = Number(data.elapsed);          // ms on the page, timed by the reader's browser
  const replyTo = data.parent_id == null || data.parent_id === '' ? null : Number(data.parent_id);
  const wantsEmails = data.notify === true;

  // Bots fill hidden fields and submit instantly. Pretend it worked so they move on.
  if (honeypot || !(elapsed >= LIMITS.minSeconds * 1000)) return json({ ok: true, pending: true });

  if (!SLUG.test(post)) return json({ error: 'Unknown post.' }, 400);
  if (name.length < 1 || name.length > LIMITS.name) return json({ error: `Please add your name (up to ${LIMITS.name} characters).` }, 400);
  if (email && (email.length > LIMITS.email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email))) return json({ error: 'That email address doesn’t look right.' }, 400);
  if (wantsEmails && !email) return json({ error: 'Add your email to hear about replies.' }, 400);
  if (body.length < 2 || body.length > LIMITS.body) return json({ error: `Comments can be up to ${LIMITS.body.toLocaleString('en')} characters.` }, 400);
  if ((body.match(/https?:\/\//g) ?? []).length > LIMITS.links) return json({ error: `Please keep it to ${LIMITS.links} links or fewer.` }, 400);

  // Replies: the parent must be a published comment on the same post.
  // Threads stay one level deep, so a reply to a reply joins the same thread.
  let parentId: number | null = null;
  if (replyTo !== null) {
    if (!Number.isInteger(replyTo) || replyTo < 1) return json({ error: 'That comment no longer exists.' }, 400);
    const parent = await env.DB.prepare(
      `SELECT id, parent_id FROM comments WHERE id = ? AND post = ? AND status = 'approved'`,
    ).bind(replyTo, post).first();
    if (!parent) return json({ error: 'That comment no longer exists.' }, 400);
    parentId = parent.parent_id ?? parent.id;
  }

  const ipHash = await hashIp(request.headers.get('cf-connecting-ip') ?? 'unknown');
  const recent = await env.DB.prepare(
    `SELECT COUNT(*) AS n FROM comments WHERE ip_hash = ? AND created_at > strftime('%Y-%m-%dT%H:%M:%SZ', 'now', '-10 minutes')`,
  ).bind(ipHash).first();
  if (recent && Number(recent.n) >= LIMITS.perTenMinutes) return json({ error: 'You’ve commented a few times already. Please wait a few minutes.' }, 429);

  const held = env.MODERATE === 'true';
  const inserted = await env.DB.prepare(
    `INSERT INTO comments (post, parent_id, name, email, body, ip_hash, notify, unsub_token, status)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).bind(post, parentId, name, email || null, body, ipHash, wantsEmails && email ? 1 : 0,
         email ? newToken() : null, held ? 'pending' : 'approved').run();

  const id = Number(inserted?.meta?.last_row_id);
  const origin = new URL(request.url).origin;
  const quiet = (p: Promise<unknown>) => waitUntil(p.catch((e) => console.log('email failed', e)));
  quiet(mailOwner(env, origin, { id, post, name, email, body, reply: !!parentId }));
  if (!held && parentId && id) quiet(sendReplyAlerts(env, origin, id));
  return json({ ok: true, pending: held, id }, 201);
}
