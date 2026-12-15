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
}

export type Ctx = { request: Request; env: Env; waitUntil: (p: Promise<unknown>) => void };

export const json = (data: unknown, status = 200) =>
  new Response(JSON.stringify(data), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' },
  });

export const postUrl = (env: Env, origin: string, post: string, id?: number) => {
  const base = (env.POST_PATH ?? '/blog/').replace(/^\/?/, '/').replace(/\/?$/, '/');
  return `${origin}${base}${post}/${id ? `#comment-${id}` : ''}`;
};

export const LIMITS = { name: 60, email: 120, body: 3000, links: 3, perTenMinutes: 3, minSeconds: 3 };
