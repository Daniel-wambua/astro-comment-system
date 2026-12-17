/* Private moderation API, used by /comments-admin/.
   Every request needs:  Authorization: Bearer <ADMIN_TOKEN>

   GET  /api/admin/comments?status=pending|approved
   POST /api/admin/comments  { action: 'approve' | 'delete', id }
                             { action: 'edit',  id, body }   → change a comment's text
                             { action: 'reply', id, body }   → reply as the author, published at once */
import { json, readJson, sameOrigin, postUrl, LIMITS, type Ctx, type Env } from '../../../server/shared';
import { sendApproved, sendReplyAlerts } from '../../../server/mail';

const AUTHOR = (env: Env) => env.AUTHOR_NAME?.trim() || 'Author';

/* A failed-password budget per client. Cloudflare isolates are short-lived, so
   this is a speed bump; put a durable WAF rate limit on /api/admin/* too. */
const AUTH_MAX = 10;
const AUTH_WINDOW_MS = 10 * 60_000;
const failures = new Map<string, { count: number; reset: number }>();

function authBlocked(ip: string) {
  const hit = failures.get(ip);
  if (!hit) return false;
  if (hit.reset <= Date.now()) { failures.delete(ip); return false; }
  return hit.count >= AUTH_MAX;
}

function noteFailure(ip: string) {
  const now = Date.now();
  const hit = failures.get(ip);
  if (!hit || hit.reset <= now) failures.set(ip, { count: 1, reset: now + AUTH_WINDOW_MS });
  else hit.count += 1;
}

function authorised(request: Request, env: Env) {
  const token = env.ADMIN_TOKEN ?? '';
  const sent = (request.headers.get('authorization') ?? '').replace(/^Bearer\s+/i, '');
  if (token.length < 16 || sent.length !== token.length) return false;
  let diff = 0;                                   // constant-time compare
  for (let i = 0; i < token.length; i++) diff |= token.charCodeAt(i) ^ sent.charCodeAt(i);
  return diff === 0;
}

function setupProblem(env: Env) {
  const t = env.ADMIN_TOKEN ?? '';
  if (!t) return 'ADMIN_TOKEN isn’t set. Add it in Cloudflare → your Pages project → Settings → Variables and Secrets, then redeploy.';
  if (t.length < 16) return 'ADMIN_TOKEN is shorter than 16 characters. Set a longer one, then redeploy.';
  if (!env.DB) return 'No D1 binding called DB. Add it in Settings → Bindings, then redeploy.';
  return null;
}

function deny(env: Env) {
  /* Authentication runs before any configuration detail is exposed. The
     specifics go to the log for the operator; callers get a generic message. */
  const problem = setupProblem(env);
  if (problem) console.log('comments admin setup:', problem);
  return json({ error: 'Comments admin is not configured.' }, 503);
}

export async function onRequestGet({ request, env }: Ctx) {
  if (!sameOrigin(request)) return json({ error: 'That request came from another site.' }, 403);
  const ip = request.headers.get('cf-connecting-ip') ?? 'unknown';
  if (authBlocked(ip)) return json({ error: 'Too many attempts. Please try again later.' }, 429);
  if (!authorised(request, env)) {
    noteFailure(ip);
    const problem = setupProblem(env);
    if (problem) return deny(env);
    await new Promise((r) => setTimeout(r, 400));
    return json({ error: 'Wrong password.' }, 401);
  }
  failures.delete(ip);
  if (setupProblem(env)) return deny(env);
  const asked = new URL(request.url).searchParams.get('status');
  const status = asked === 'approved' || asked === 'spam' ? asked : 'pending';
  const origin = new URL(request.url).origin;
  const { results } = await env.DB.prepare(
    `SELECT c.id, c.post, c.parent_id, c.name, c.email, c.body, c.is_author, c.status, c.created_at,
            p.name AS parent_name
       FROM comments c LEFT JOIN comments p ON p.id = c.parent_id
       WHERE c.status = ? ORDER BY c.created_at DESC, c.id DESC LIMIT 200`,
  ).bind(status).all();
  /* Canonical per-comment URL. The site may serve posts from several path
     prefixes, so each row carries its own link instead of one shared base. */
  const comments = results.map((c: any) => ({ ...c, url: postUrl(env, origin, c.post, c.id) }));
  const postPath = (env.POST_PATH ?? '/blog/').replace(/^\/?/, '/').replace(/\/?$/, '/');
  return json({ comments, postPath });
}

export async function onRequestPost({ request, env, waitUntil }: Ctx) {
  if (!sameOrigin(request)) return json({ error: 'That request came from another site.' }, 403);
  const ip = request.headers.get('cf-connecting-ip') ?? 'unknown';
  if (authBlocked(ip)) return json({ error: 'Too many attempts. Please try again later.' }, 429);
  if (!authorised(request, env)) {
    noteFailure(ip);
    const problem = setupProblem(env);
    if (problem) return deny(env);
    await new Promise((r) => setTimeout(r, 400));
    return json({ error: 'Wrong password.' }, 401);
  }
  failures.delete(ip);
  if (setupProblem(env)) return deny(env);
  const origin = new URL(request.url).origin;
  const later = (p: Promise<unknown>) => waitUntil(p.catch((e) => console.log('email failed', e)));

  const parsed = await readJson(request);
  if (!parsed.ok) return json({ error: parsed.error }, parsed.status);
  const data = parsed.data;
  const id = Number(data.id);
  if (!Number.isInteger(id) || id < 1) return json({ error: 'Bad comment id.' }, 400);
  const text = String(data.body ?? '').trim();

  if (data.action === 'approve') {
    const before = await env.DB.prepare(`SELECT status, parent_id FROM comments WHERE id = ?`).bind(id).first();
    if (!before) return json({ error: 'That comment no longer exists.' }, 404);
    await env.DB.prepare(`UPDATE comments SET status = 'approved' WHERE id = ?`).bind(id).run();
    if (before.status !== 'approved') {
      later(sendApproved(env, origin, id));
      if (before.parent_id) later(sendReplyAlerts(env, origin, id));
    }
    return json({ ok: true });
  }
  if (data.action === 'spam') {
    // A spam parent takes its replies with it, so nothing is left dangling.
    await env.DB.batch([
      env.DB.prepare(`UPDATE comments SET status = 'spam' WHERE parent_id = ?`).bind(id),
      env.DB.prepare(`UPDATE comments SET status = 'spam' WHERE id = ?`).bind(id),
    ]);
    return json({ ok: true });
  }
  if (data.action === 'delete') {
    await env.DB.batch([
      env.DB.prepare(`DELETE FROM comments WHERE parent_id = ?`).bind(id),
      env.DB.prepare(`DELETE FROM comments WHERE id = ?`).bind(id),
    ]);
    return json({ ok: true });
  }
  if (data.action === 'edit') {
    if (text.length < 1 || text.length > LIMITS.body) return json({ error: `A comment can be up to ${LIMITS.body.toLocaleString('en')} characters.` }, 400);
    const res = await env.DB.prepare(`UPDATE comments SET body = ? WHERE id = ?`).bind(text, id).run();
    if (res?.meta && res.meta.changes === 0) return json({ error: 'That comment no longer exists.' }, 404);
    return json({ ok: true });
  }
  if (data.action === 'reply') {
    if (text.length < 1 || text.length > LIMITS.body) return json({ error: `A reply can be up to ${LIMITS.body.toLocaleString('en')} characters.` }, 400);
    const parent = await env.DB.prepare(`SELECT post, parent_id, status FROM comments WHERE id = ?`).bind(id).first();
    if (!parent) return json({ error: 'That comment no longer exists.' }, 404);
    const threadId = parent.parent_id ?? id;       // keep replies one level deep
    const [, inserted] = await env.DB.batch([
      env.DB.prepare(`UPDATE comments SET status = 'approved' WHERE id = ?`).bind(id),
      env.DB.prepare(
        `INSERT INTO comments (post, parent_id, name, body, is_author, status) VALUES (?, ?, ?, ?, 1, 'approved')`,
      ).bind(parent.post, threadId, AUTHOR(env), text),
    ]);
    if (parent.status !== 'approved') {
      later(sendApproved(env, origin, id));
      if (parent.parent_id) later(sendReplyAlerts(env, origin, id));
    }
    const replyId = Number(inserted?.meta?.last_row_id);
    if (replyId) later(sendReplyAlerts(env, origin, replyId));
    return json({ ok: true });
  }
  return json({ error: 'Unknown action.' }, 400);
}
