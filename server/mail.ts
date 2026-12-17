/* Optional email through Resend (https://resend.com, free tier is plenty for comments).
   Everything here is off until RESEND_API_KEY and MAIL_FROM are set. Then:
     - OWNER_EMAIL (if set) gets a heads-up for every new comment, with the commenter as Reply-To
     - readers who tick "Email me when someone replies" get reply alerts, with one-click unsubscribe
   A failed email never blocks or loses a comment. */
import { cleanSubject, LIMITS, postUrl, type Env } from './shared';

export const mailOn = (env: Env) => !!(env.RESEND_API_KEY && env.MAIL_FROM);

export function newToken() {
  const b = new Uint8Array(18);
  crypto.getRandomValues(b);
  return [...b].map((x) => x.toString(16).padStart(2, '0')).join('');
}

const esc = (s: string) =>
  s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]!));
const excerpt = (s: string, n = 280) => (s.length > n ? s.slice(0, n - 1).trimEnd() + '…' : s);

async function send(env: Env, mail: { to: string; subject: string; text: string; html?: string; replyTo?: string; unsub?: string }) {
  const res = await fetch(`${env.RESEND_API_URL ?? 'https://api.resend.com'}/emails`, {
    method: 'POST',
    headers: { authorization: `Bearer ${env.RESEND_API_KEY}`, 'content-type': 'application/json' },
    signal: AbortSignal.timeout(10000),
    body: JSON.stringify({
      from: env.MAIL_FROM, to: [mail.to], subject: mail.subject, text: mail.text,
      ...(mail.html ? { html: mail.html } : {}),
      ...(mail.replyTo ? { reply_to: mail.replyTo } : {}),
      ...(mail.unsub ? { headers: { 'List-Unsubscribe': `<${mail.unsub}>`, 'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click' } } : {}),
    }),
  });
  if (!res.ok) console.log('Resend error', res.status, await res.text().catch(() => ''));
}

function layout(origin: string, heading: string, body: string, link: string, label: string, unsub: string) {
  const host = esc(new URL(origin).host);
  return `<!doctype html><html><body style="margin:0;background:#f5f5f4;font-family:system-ui,Segoe UI,Arial,sans-serif;color:#111">
  <div style="max-width:560px;margin:0 auto;padding:32px 24px">
    <div style="background:#fff;border-radius:12px;padding:28px">
      <h1 style="margin:0 0 16px;font-size:20px;line-height:1.3">${heading}</h1>
      <p style="margin:16px 0;padding:12px 16px;border-left:3px solid #111;background:#f5f5f4;white-space:pre-line">${esc(excerpt(body))}</p>
      <p style="margin:24px 0 0"><a href="${link}" style="display:inline-block;background:#111;color:#fff;text-decoration:none;font-weight:600;padding:12px 22px;border-radius:999px">${label}</a></p>
    </div>
    <p style="margin:24px 0 0;font-size:12px;color:#555">You asked to hear about replies on ${host}. <a href="${unsub}" style="color:#555">Stop these emails</a>.</p>
  </div></body></html>`;
}

/** Heads-up to the site owner about a new comment. */
export async function mailOwner(env: Env, origin: string, c: { id: number; post: string; name: string; email?: string; body: string; reply: boolean }) {
  if (!mailOn(env) || !env.OWNER_EMAIL) return;
  await send(env, {
    to: env.OWNER_EMAIL,
    subject: cleanSubject(`New ${c.reply ? 'reply' : 'comment'} on ${c.post} from ${c.name}`),
    text: `${c.body}\n\n—\n${c.name}${c.email ? ` <${c.email}>` : ''}\n${postUrl(env, origin, c.post, c.id)}\nManage: ${origin}/comments-admin/`,
    ...(c.email ? { replyTo: c.email } : {}),
  });
}

/** Double opt-in: reply alerts stay off until the reader confirms this link. */
export async function mailConfirm(env: Env, origin: string, email: string, token: string) {
  if (!mailOn(env)) return;
  const link = `${origin}/api/comments/confirm?t=${token}`;
  const host = esc(new URL(origin).host);
  await send(env, {
    to: email,
    subject: cleanSubject(`Confirm reply alerts on ${host}`),
    text: `Confirm reply alerts for ${host}:\n\n${link}\n\nIf this wasn't you, ignore this email. No alerts will be sent.`,
    html: `<!doctype html><html><body style="margin:0;background:#f5f5f4;font-family:system-ui,Segoe UI,Arial,sans-serif;color:#111">
      <div style="max-width:560px;margin:0 auto;padding:32px 24px">
        <div style="background:#fff;border-radius:12px;padding:28px">
          <h1 style="margin:0 0 16px;font-size:20px;line-height:1.3">Confirm reply alerts</h1>
          <p style="margin:16px 0;line-height:1.6">One click turns on reply alerts for comments you write on ${host}. If this wasn't you, ignore this email. No alerts will be sent.</p>
          <p style="margin:24px 0 0"><a href="${link}" style="display:inline-block;background:#111;color:#fff;text-decoration:none;font-weight:600;padding:12px 22px;border-radius:999px">Turn on reply alerts</a></p>
        </div>
      </div></body></html>`,
  });
}

/** "Your comment is live": when a held comment from someone who opted in gets approved. */
export async function sendApproved(env: Env, origin: string, id: number) {
  if (!mailOn(env)) return;
  const c = await env.DB.prepare(
    `SELECT id, post, name, email, body, notify, unsub_token FROM comments WHERE id = ? AND status = 'approved'`,
  ).bind(id).first();
  if (!c || !c.notify || !c.email || !c.unsub_token) return;
  const link = postUrl(env, origin, c.post, c.id);
  const unsub = `${origin}/api/comments/unsubscribe?t=${c.unsub_token}`;
  await send(env, {
    to: c.email, subject: 'Your comment is live', unsub,
    html: layout(origin, 'Your comment is live', c.body, link, 'See it on the post', unsub),
    text: `Your comment is live.\n\n${excerpt(c.body)}\n\n${link}\n\nStop these emails: ${unsub}`,
  });
}

/** "New reply": to everyone in the thread who opted in, except whoever wrote the reply. */
export async function sendReplyAlerts(env: Env, origin: string, replyId: number) {
  if (!mailOn(env)) return;
  const r = await env.DB.prepare(
    `SELECT id, post, parent_id, name, email, body, is_author FROM comments WHERE id = ? AND status = 'approved'`,
  ).bind(replyId).first();
  if (!r || !r.parent_id) return;
  const { results } = await env.DB.prepare(
    `SELECT email, unsub_token FROM comments
      WHERE (id = ? OR parent_id = ?) AND status = 'approved' AND notify = 1
        AND email IS NOT NULL AND unsub_token IS NOT NULL AND id != ?`,
  ).bind(r.parent_id, r.parent_id, r.id).all();
  const seen = new Set<string>();
  const replier = String(r.email ?? '').toLowerCase();
  const link = postUrl(env, origin, r.post, r.id);
  const who = r.is_author ? `${r.name} (the author)` : r.name;
  let sent = 0;
  for (const p of results) {
    if (sent >= LIMITS.alertsPerReply) {
      console.log('reply alerts capped at', LIMITS.alertsPerReply, 'for post', r.post);
      break;
    }
    const to = String(p.email).toLowerCase();
    if (seen.has(to) || (replier && to === replier)) continue;
    seen.add(to);
    sent += 1;
    const unsub = `${origin}/api/comments/unsubscribe?t=${p.unsub_token}`;
    await send(env, {
      to: p.email, subject: cleanSubject(`${r.name} replied to the conversation`), unsub,
      html: layout(origin, `${esc(who)} replied`, r.body, link, 'Read and reply', unsub),
      text: `${who} replied:\n\n${excerpt(r.body)}\n\n${link}\n\nStop these emails: ${unsub}`,
    });
  }
}
