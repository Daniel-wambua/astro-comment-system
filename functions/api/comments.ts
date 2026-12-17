/* Public comments API (Cloudflare Pages Function, backed by D1).
   GET  /api/comments?post=<slug>  → published comments for a post
   POST /api/comments              → a new comment or reply
   Spam protection without a captcha: a hidden honeypot field, a minimum time on the page,
   a three-link limit and a rate limit per (hashed) IP address. */
import { json, readJson, sameOrigin, cleanName, LIMITS, type Ctx, type Env } from '../../server/shared';
import { mailConfirm, mailOn, mailOwner, newToken, sendReplyAlerts } from '../../server/mail';
import { spamVerdict } from '../../server/spam';

/* The key is the canonical URL path (e.g. `pentesting/hackthebox/htb-nimbus`).
   Encoded paths carry uppercase letters and percent escapes, so this accepts
   any printable path character except query and fragment markers. */
const SLUG = /^[A-Za-z0-9][^\u0000-\u001f\u007f?#]{0,199}$/;

async function hashIp(ip: string, salt: string | undefined) {
  const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(`${salt ?? 'astro-d1-comments'}:${ip}`));
  return [...new Uint8Array(buf)].slice(0, 12).map((b) => b.toString(16).padStart(2, '0')).join('');
}

/* Light in-isolate read throttle. Durable protection belongs at the edge, but
   this stops a single client from hammering the 500-row query in a loop. */
const READ_LIMIT = 120;
const READ_WINDOW_MS = 60_000;
const readHits = new Map<string, { count: number; reset: number }>();

function allowRead(ip: string): boolean {
  const now = Date.now();
  const hit = readHits.get(ip);
  if (!hit || hit.reset <= now) {
    if (readHits.size > 2000) {
      for (const [key, value] of readHits) if (value.reset <= now) readHits.delete(key);
    }
    readHits.set(ip, { count: 1, reset: now + READ_WINDOW_MS });
    return true;
  }
  if (hit.count >= READ_LIMIT) return false;
  hit.count += 1;
  return true;
}

export async function onRequestGet({ request, env }: Ctx) {
  if (!env.DB) return json({ error: 'Comments are not set up yet (no D1 binding called DB).' }, 503);
  const ip = request.headers.get('cf-connecting-ip') ?? 'unknown';
  if (!allowRead(ip)) return json({ error: 'Too many requests. Please wait a moment.' }, 429);

  const url = new URL(request.url);
  const post = url.searchParams.get('post') ?? '';
  if (!SLUG.test(post)) return json({ error: 'Unknown post.' }, 400);

  const sort = url.searchParams.get('sort') === 'old' ? 'old' : 'new';
  const beforeRaw = url.searchParams.get('before') ?? '';
  const before = /^\d+$/.test(beforeRaw) ? Number(beforeRaw) : null;
  const asked = Number(url.searchParams.get('limit') ?? 50);
  const limit = Number.isFinite(asked) ? Math.min(100, Math.max(1, Math.trunc(asked))) : 50;

  /* Count only what will render: approved top-level comments plus their
     approved replies. A spam parent does not contribute orphaned children. */
  const totalRow = await env.DB.prepare(
    `SELECT COUNT(*) AS n FROM comments c
      WHERE c.post = ? AND c.status = 'approved'
        AND (c.parent_id IS NULL OR EXISTS (
          SELECT 1 FROM comments p WHERE p.id = c.parent_id AND p.status = 'approved'))`,
  ).bind(post).first();
  const total = Number(totalRow?.n ?? 0);

  const order = sort === 'old' ? 'ASC' : 'DESC';
  const cursor = sort === 'old' ? '>' : '<';
  const { results: parents } = await env.DB.prepare(
    `SELECT id, parent_id, name, body, is_author, created_at
       FROM comments
      WHERE post = ? AND status = 'approved' AND parent_id IS NULL
        AND (? IS NULL OR id ${cursor} ?)
      ORDER BY id ${order}
      LIMIT ?`,
  ).bind(post, before, before, limit + 1).all();

  const hasMore = parents.length > limit;
  const page = parents.slice(0, limit);
  const ids = page.map((p: any) => Number(p.id));

  let replies: any[] = [];
  if (ids.length) {
    const marks = ids.map(() => '?').join(',');
    const out = await env.DB.prepare(
      `SELECT id, parent_id, name, body, is_author, created_at
         FROM comments
        WHERE parent_id IN (${marks}) AND status = 'approved'
        ORDER BY id ASC`,
    ).bind(...ids).all();
    replies = out.results;
  }

  const next = hasMore && page.length ? Number(page[page.length - 1].id) : null;
  // `notify` tells the page whether to offer "email me about replies".
  return json({ comments: [...page, ...replies], notify: mailOn(env), total, hasMore, next, sort });
}

export async function onRequestPost({ request, env, waitUntil }: Ctx) {
  if (!env.DB) return json({ error: 'Comments are not set up yet (no D1 binding called DB).' }, 503);
  if (!sameOrigin(request)) return json({ error: 'That request came from another site.' }, 403);

  const parsed = await readJson(request);
  if (!parsed.ok) return json({ error: parsed.error }, parsed.status);
  const data = parsed.data;

  const post = String(data.post ?? '');
  const name = cleanName(String(data.name ?? ''));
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
  const linkCount = (body.match(/https?:\/\//g) ?? []).length;
  if (linkCount > LIMITS.links) return json({ error: `Please keep it to ${LIMITS.links} links or fewer.` }, 400);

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

  const ipHash = await hashIp(request.headers.get('cf-connecting-ip') ?? 'unknown', env.IP_SALT);
  const recent = await env.DB.prepare(
    `SELECT COUNT(*) AS n FROM comments WHERE ip_hash = ? AND created_at > strftime('%Y-%m-%dT%H:%M:%SZ', 'now', '-10 minutes')`,
  ).bind(ipHash).first();
  if (recent && Number(recent.n) >= LIMITS.perTenMinutes) return json({ error: 'You’ve commented a few times already. Please wait a few minutes.' }, 429);

  const mode = String(env.MODERATE ?? '').toLowerCase();
  const verdict = mode === 'auto'
    ? spamVerdict({ name, email, body, links: linkCount })
    : null;
  const forced = mode === 'true';
  const autoSpam = Boolean(verdict?.spam);
  const held = forced || autoSpam || Boolean(verdict?.hold);
  const status = autoSpam ? 'spam' : held ? 'pending' : 'approved';
  if (verdict?.hold) console.log('comment auto-moderated', JSON.stringify({ score: verdict.score, reasons: verdict.reasons }));

  /* Alerts are double opt-in: the address is stored unconfirmed until the
     reader clicks the link in the confirmation email. */
  const token = email ? newToken() : null;
  const inserted = await env.DB.prepare(
    `INSERT INTO comments (post, parent_id, name, email, body, ip_hash, notify, unsub_token, status)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).bind(post, parentId, name, email || null, body, ipHash, 0,
         token, status).run();

  const id = Number(inserted?.meta?.last_row_id);
  const origin = new URL(request.url).origin;
  const quiet = (p: Promise<unknown>) => waitUntil(p.catch((e) => console.log('email failed', e)));
  if (!autoSpam) {
    quiet(mailOwner(env, origin, { id, post, name, email, body, reply: !!parentId }));
    if (wantsEmails && email && token) quiet(mailConfirm(env, origin, email, token));
  }
  if (status === 'approved' && parentId && id) quiet(sendReplyAlerts(env, origin, id));
  // A spam-flagged comment gets the same answer as a held one; there is no
  // reason to tell a bot which bucket it landed in.
  return json({ ok: true, pending: status !== 'approved', id }, 201);
}
