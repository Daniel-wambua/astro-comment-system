/* Private moderation API, used by /comments-admin/.
   Every request needs:  Authorization: Bearer <ADMIN_TOKEN>

   GET  /api/admin/comments?status=pending|approved
   POST /api/admin/comments  { action: 'approve' | 'delete', id }
                             { action: 'edit',  id, body }   → change a comment's text
                             { action: 'reply', id, body }   → reply as the author, published at once */
import { json, LIMITS, type Ctx, type Env } from '../../../server/shared';
import { sendApproved, sendReplyAlerts } from '../../../server/mail';

const AUTHOR = (env: Env) => env.AUTHOR_NAME?.trim() || 'Author';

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

export async function onRequestGet({ request, env }: Ctx) {
  const problem = setupProblem(env);
  if (problem) return json({ error: problem }, 503);
  if (!authorised(request, env)) return json({ error: 'Wrong password.' }, 401);
  const status = new URL(request.url).searchParams.get('status') === 'approved' ? 'approved' : 'pending';
  const { results } = await env.DB.prepare(
    `SELECT c.id, c.post, c.parent_id, c.name, c.email, c.body, c.is_author, c.status, c.created_at,
            p.name AS parent_name
       FROM comments c LEFT JOIN comments p ON p.id = c.parent_id
       WHERE c.status = ? ORDER BY c.created_at DESC, c.id DESC LIMIT 200`,
  ).bind(status).all();
  const postPath = (env.POST_PATH ?? '/blog/').replace(/^\/?/, '/').replace(/\/?$/, '/');
  return json({ comments: results, postPath });
}

export async function onRequestPost({ request, env, waitUntil }: Ctx) {
  const problem = setupProblem(env);
  if (problem) return json({ error: problem }, 503);
  if (!authorised(request, env)) return json({ error: 'Wrong password.' }, 401);
  const origin = new URL(request.url).origin;
  const later = (p: Promise<unknown>) => waitUntil(p.catch((e) => console.log('email failed', e)));

  let data: Record<string, unknown>;
  try { data = await request.json(); } catch { return json({ error: 'Bad request.' }, 400); }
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
