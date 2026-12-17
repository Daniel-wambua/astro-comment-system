/* Shared helpers for the Pages Functions. Not a route: Cloudflare only turns files inside
   functions/ into URLs, and this folder sits outside it. */

export interface Env {
  DB: any;                 // D1 binding, variable name DB
  ADMIN_TOKEN?: string;    // password for /comments-admin/ (16+ characters)
  MODERATE?: string;       // "true" = hold new comments for approval
  POST_PATH?: string;      // where posts live, for links in emails. Default /blog/
  RESEND_API_KEY?: string; // optional email, see server/mail.ts
  MAIL_FROM?: string;
  OWNER_EMAIL?: string;
  AUTHOR_NAME?: string;    // name on your replies from the admin page. Default "Author"
  RESEND_API_URL?: string; // testing only
  IP_SALT?: string;        // optional secret salt for the rate-limit IP hash
}

export type Ctx = { request: Request; env: Env; waitUntil: (p: Promise<unknown>) => void };

export const json = (data: unknown, status = 200) =>
  new Response(JSON.stringify(data), {
    status,
    headers: {
      'content-type': 'application/json; charset=utf-8',
      'cache-control': 'no-store',
      'x-content-type-options': 'nosniff',
    },
  });

export const postUrl = (env: Env, origin: string, post: string, id?: number) => {
  /* A post key with a slash is a canonical path (e.g. `ctf/foo`), so the site
     root is the right base. A bare key keeps the historical /blog/ default. */
  const fallback = post.includes('/') ? '/' : '/blog/';
  const base = (env.POST_PATH ?? fallback).replace(/^\/?/, '/').replace(/\/?$/, '/');
  return `${origin}${base}${post}/${id ? `#comment-${id}` : ''}`;
};

export const LIMITS = { name: 60, email: 120, body: 3000, links: 3, perTenMinutes: 3, minSeconds: 3, alertsPerReply: 25 };

/* Bodies are small by design. Refusing oversized requests before parsing keeps a
   giant JSON payload from tying up the worker. */
export const MAX_JSON_BYTES = 16 * 1024;

export type JsonRead =
  | { ok: true; data: Record<string, unknown> }
  | { ok: false; status: number; error: string };

/** Read a body without ever buffering more than `max` bytes. */
export async function readTextCapped(request: Request, max: number): Promise<string | null> {
  if (!request.body) return '';
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value) continue;
      total += value.byteLength;
      if (total > max) {
        await reader.cancel().catch(() => {});
        return null;
      }
      chunks.push(value);
    }
  } catch {
    return null;
  }
  const merged = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    merged.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return new TextDecoder().decode(merged);
}

/**
 * Read a JSON object from a request, enforcing the content type and a size cap.
 *
 * The JSON content type matters beyond hygiene: a cross-site HTML form or a
 * `text/plain` fetch cannot set it, so requiring it removes a CSRF path that
 * would otherwise let another site post comments in a reader's browser.
 */
export async function readJson(request: Request): Promise<JsonRead> {
  const type = request.headers.get('content-type') ?? '';
  if (!/^application\/json\b/i.test(type)) {
    return { ok: false, status: 415, error: 'Send this request as JSON.' };
  }
  const declared = Number(request.headers.get('content-length') ?? 0);
  if (declared > MAX_JSON_BYTES) {
    return { ok: false, status: 413, error: 'That request is too large.' };
  }
  const text = await readTextCapped(request, MAX_JSON_BYTES);
  if (text === null) {
    return { ok: false, status: 413, error: 'That request is too large.' };
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return { ok: false, status: 400, error: 'Something went wrong. Please try again.' };
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return { ok: false, status: 400, error: 'Something went wrong. Please try again.' };
  }
  return { ok: true, data: parsed as Record<string, unknown> };
}

/**
 * Same-origin check for browser writes. Requests without an Origin header
 * (curl, tests, server-to-server) are allowed; browsers always send one on a
 * cross-origin POST, including `no-cors` fetches.
 */
export function sameOrigin(request: Request): boolean {
  const origin = request.headers.get('origin');
  if (!origin) return true;
  try {
    return new URL(origin).host === new URL(request.url).host;
  } catch {
    return false;
  }
}

/**
 * Names are displayed and used in email subjects. Strip control characters
 * (notably CR/LF) and collapse whitespace so a name cannot forge a new line or
 * pretend to be several fields.
 */
export function cleanName(value: string): string {
  return value
    .replace(/[\u0000-\u001f\u007f]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export function cleanSubject(value: string): string {
  return value.replace(/[\r\n\u0000]/g, ' ').trim().slice(0, 120);
}
