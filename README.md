# Astro D1 Comments

Free, self-hosted comments for [Astro](https://astro.build) sites on Cloudflare Pages, stored in Cloudflare D1.

Your readers type a name and a comment. They don't need a GitHub account, a social login or a captcha, and nothing tracks them. You own the data. On Cloudflare's free plan it costs nothing.

**[See it working on a real blog →](https://tanvirfaisal.me/blog/astro-blog-comments-cloudflare-d1/#comments-title)** Scroll to the comments under the post, and leave one if you like. The post also explains why I built it and how each piece works.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/screenshot-dark.png">
  <img src="docs/screenshot-light.png" alt="The comment section: threaded comments with an Author badge on replies, and a form asking for a name, an optional email and a comment." width="672">
</picture>

<sub>The demo post with sample comments. It follows your site's light or dark theme.</sub>

<details>
<summary>The admin page</summary>

<img src="docs/screenshot-admin.png" alt="The admin page with Waiting and Published tabs, and Reply, Edit and Delete on every comment." width="672">

</details>

## What you get

- **Comments and replies.** Threads are one level deep, so they stay easy to read on a phone.
- **No accounts for readers.** They give a name, plus an email if they want reply alerts. The email is never shown.
- **Spam protection without a captcha.** A hidden honeypot field, a minimum time on the page, a three-link limit and a rate limit per hashed IP address.
- **Publish at once or hold for approval.** One setting switches between the two.
- **An admin page at `/comments-admin/`.** Approve, edit, reply as the author with an Author badge, or delete. It's protected by a password you set.
- **Optional emails through [Resend](https://resend.com).** You get a heads-up for each new comment, readers can opt in to reply alerts, and every email has a one-click unsubscribe.
- **No new comments need a rebuild.** Comments load in the browser, so your site stays fully static.
- **Accessible and small.** Native form validation, status messages read out by screen readers, 44px tap targets, and no dependencies besides Astro.

## How it works

```
Your Astro page ── <Comments post="my-post" /> ── fetch ──▶ /api/comments  (Pages Function)
                                                                │
/comments-admin/ ── password ─────────────────────▶ /api/admin/comments
                                                                │
                                                          Cloudflare D1
```

The `functions/` folder holds [Cloudflare Pages Functions](https://developers.cloudflare.com/pages/functions/). Cloudflare deploys them next to your static site, so you don't need an Astro adapter or server output.

## Try it locally

```sh
npm install
npm run db:local                 # creates the table in a local D1 database
cp .dev.vars.example .dev.vars   # then set ADMIN_TOKEN to any 16+ character password
npm run preview                  # builds and serves the site with the functions
```

Open http://localhost:8788/blog/hello-world/, leave a comment, then manage it at http://localhost:8788/comments-admin/.

`npm run dev` doesn't run Cloudflare Functions, so use `npm run preview` whenever you need the comments to work.

## Deploy

1. **Create the database.**
   ```sh
   npx wrangler d1 create comments
   ```
   Copy the `database_id` it prints into `wrangler.toml`.
2. **Create the table.**
   ```sh
   npx wrangler d1 execute comments --remote --file=schema.sql
   ```
   Or paste `schema.sql` into the D1 console in the Cloudflare dashboard.
3. **Deploy to Cloudflare Pages.** Connect your Git repository in the dashboard, with build command `npm run build` and output folder `dist`. You can also run `npm run build && npx wrangler pages deploy dist`.
4. **Bind the database.** In your Pages project, go to **Settings → Bindings → Add → D1 database**, use the variable name `DB` and pick your database. A `wrangler.toml` deploy does this for you.
5. **Set the admin password.** Under **Settings → Variables and Secrets**, add `ADMIN_TOKEN` as a secret of 16 characters or more. Then redeploy.

## Add it to an existing Astro site

Copy these files into your project:

| From this repo | What it is |
|---|---|
| `src/components/Comments.astro` | The comment list and form |
| `src/pages/comments-admin.astro` | The admin page, which uses `src/layouts/Layout.astro` (swap in your own layout) |
| `functions/` | The API |
| `server/` | Shared code and email |
| `schema.sql` | The table |

Then put the component under your posts, for example in `src/pages/blog/[...slug].astro`:

```astro
---
import Comments from '../../components/Comments.astro';
// ...
---
<article>...</article>
<Comments post={post.id} />
```

`post` is the post's slug, which can use lowercase letters, numbers, dashes and slashes. Keep it stable, because comments are stored against it.

Also add `Disallow: /comments-admin/` to your `robots.txt`.

## Settings

Set these in **Settings → Variables and Secrets**, or in `.dev.vars` for local testing.

| Name | Needed | What it does |
|---|---|---|
| `ADMIN_TOKEN` | Yes, for the admin page | The admin password, 16+ characters. Set it as a secret. |
| `MODERATE` | No | Set to `true` to hold new comments for approval. |
| `AUTHOR_NAME` | No | The name on your replies from the admin page. Default `Author`. |
| `POST_PATH` | No | Where your posts live, used for links in emails and on the admin page. Default `/blog/`. |
| `RESEND_API_KEY` | No | Turns on email, together with `MAIL_FROM`. Set it as a secret. |
| `MAIL_FROM` | No | The sender address, for example `Your Name <comments@yourdomain.com>`. Its domain must be verified in Resend. |
| `OWNER_EMAIL` | No | Where to send a heads-up for each new comment. |

With `RESEND_API_KEY` and `MAIL_FROM` set, readers see an "Email me when someone replies" box. Without them, the box is hidden and no email is sent.

## Make it look like your site

The component inherits your fonts and text colour and works in light and dark mode. To match your brand, set any of these variables in your own CSS:

```css
.c-root {
  --c-accent: #0f6b4f;      /* buttons, links, Author badge, reply line */
  --c-accent-text: #fff;    /* text on the accent colour */
  --c-surface: #fff;        /* comment card background */
  --c-border: #e5e5e5;
  --c-muted: #555;
  --c-radius: 16px;
}
```

## Limits you can change

The limits live in `LIMITS` in `server/shared.ts`:

- names up to 60 characters and comments up to 3,000
- 3 links per comment
- 3 comments per IP address every 10 minutes
- at least 3 seconds on the page before posting

If you change the length or link limit, update the matching text and `maxlength` in `Comments.astro`.

## Tests

```sh
npm test
```

The tests run the API against a fake database, so they need no Cloudflare account or network. They cover publishing, moderation mode, every spam check, validation, threads and every admin action.

## Privacy

This stores the name, the comment, the email if given, and a shortened SHA-256 hash of the commenter's IP address for rate limiting. It never stores the raw IP. It sets no cookies. The admin page keeps your password in your browser's localStorage until you sign out. Mention comments in your privacy policy.

## License

MIT. Use it, change it, ship it. A link back is appreciated but not required.

Made by [Tanvir Faisal](https://tanvirfaisal.me).
