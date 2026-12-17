<h1 align="center">HavocSec - Astro D1 Comments</h1>
<p align="center">
<a href="https://havocsec.dev"><img src="https://havocsec.dev/images/logohavocsec.png" width="48" /><br /></a>
<i>This repo contains the source for the self-hosted comment system on HavocSec</i>
<br />
<i>Comments for Astro sites on Cloudflare Pages, stored in Cloudflare D1</i>
<br />
<b>🌐 <a href="https://havocsec.dev">havocsec.dev</a> | 💬 <a href="https://havocsec.dev/ctf/midnight-sun-ctf-2026-writeup/#c-title">See it on a live writeup</a></b> <br />
</p>

<p align="center">
  <img src="https://img.shields.io/badge/License-MIT-blue.svg" alt="License: MIT" />
  <img src="https://img.shields.io/badge/Astro-7-BC52EE?logo=astro&logoColor=white" alt="Astro 7" />
  <img src="https://img.shields.io/badge/Cloudflare-Pages-F38020?logo=cloudflare&logoColor=white" alt="Cloudflare Pages" />
  <img src="https://img.shields.io/badge/Cloudflare-D1-F38020?logo=cloudflare&logoColor=white" alt="Cloudflare D1" />
  <img src="https://img.shields.io/badge/Tests-passing-brightgreen" alt="Tests passing" />
</p>

## Motive

Disqus is heavy, third-party and ad funded. This replaces it with a small, self-hosted comment system that runs on Cloudflare Pages and D1, where the data lives in my own account and the UI can be styled to match the blog.

It started from an open-source template by the original author (credited under Attribution below), then was redesigned, hardened and extended for HavocSec.

## About

Readers type a name and a comment. No GitHub account, social login or captcha. Comments load in the browser, so new comments appear without rebuilding the site. The public component, the admin page and the API all live in this repo:

- `src/components/Comments.astro` - the discussion UI
- `src/pages/comments-admin.astro` - the moderation page at `/comments-admin/`
- `functions/` - Cloudflare Pages Functions for the API
- `server/` - shared code, email and spam scoring
- `schema.sql` - the D1 table

The discussion is collapsed to one row under an article and opens on demand. Inside it there is a composer, message bubbles, one-level replies behind an "N replies" fold, sorting, a character counter, safe linkification and pagination. Replies alert opted-in readers through Resend with double opt-in, and `MODERATE=auto` publishes normal comments instantly while holding spam-like ones for review.

The live look and feel is on the blog: [open a writeup and scroll to the discussion](https://havocsec.dev/ctf/midnight-sun-ctf-2026-writeup/#c-title). The link jumps to the Discussion row; open it to read and post.

## What you get

- **Comments and replies.** Threads are one level deep, so they stay easy to read on a phone.
- **No accounts for readers.** A name is required, an email is optional and never shown.
- **Host-adaptive theme.** Inherits your font and colours, follows light or dark pages, and exposes CSS variables for a custom accent, surfaces, borders and radius.
- **Spam protection without a captcha.** Honeypot, minimum time on page, link limit, per-IP rate limit and an optional heuristic scorer.
- **Publish at once, hold for approval, or auto-moderate.** `MODERATE=auto` publishes normal comments instantly and holds obvious spam. The worst ones go straight to the Spam tab.
- **An admin page at `/comments-admin/`.** Approve, edit, mark spam, reply as the author with an Author badge, or delete. Protected by a password you set.
- **Optional emails through Resend.** Owner heads-up, double opt-in reply alerts and one-click unsubscribe.
- **Security hardening.** JSON-only same-origin writes, bounded request bodies, security headers, confirmation pages for mail links, throttled reads and admin logins.
- **Accessible.** Native validation, screen-reader status messages, keyboard focus, reduced-motion support and 44px touch targets.

There are no new dependencies beyond Astro.

## Usage

### Option #1 - Cloudflare Pages

1. Create the database:

   ```sh
   npx wrangler d1 create comments
   ```

   Copy the `database_id` into `wrangler.toml`.

2. Create the table:

   ```sh
   npx wrangler d1 execute comments --remote --file=schema.sql
   ```

3. Connect the repo in the Cloudflare Pages dashboard, build command `npm run build`, output folder `dist`. Or run `npm run build && npx wrangler pages deploy dist`.

4. Bind the D1 database with the variable name `DB`.

5. Add the settings from the table below under **Settings → Variables and Secrets**. Set `ADMIN_TOKEN` as a secret.

### Option #2 - Local

```sh
npm install
npm run db:local                 # creates the table in a local D1 database
cp .dev.vars.example .dev.vars   # then set ADMIN_TOKEN to any 16+ character password
npm run preview                  # builds and serves the site with the functions
```

Open http://localhost:8788/blog/hello-world/, leave a comment, then manage it at http://localhost:8788/comments-admin/.

`npm run dev` doesn't run Cloudflare Functions, so use `npm run preview` whenever you need the comments to work.

<details><summary>Add it to an existing Astro site</summary>

Copy these files into your project:

| From this repo | What it is |
|---|---|
| `src/components/Comments.astro` | The comment list and form |
| `src/pages/comments-admin.astro` | The admin page, which uses `src/layouts/Layout.astro` (swap in your own layout) |
| `functions/` | The API |
| `server/` | Shared code, email and spam scoring |
| `schema.sql` | The table |
| `public/_headers` | Security headers for the admin and API |

Put the component under your posts:

```astro
---
import Comments from '../../components/Comments.astro';
// ...
---
<article>...</article>
<Comments post={post.id} />
```

`post` is the post key. Keep it stable, because comments are stored against it. Pass the canonical URL path without a leading or trailing slash, for example `post="ctf/my-writeup"` or `post="pentesting/hackthebox/nimbus"`. A key containing a slash is treated as a root-relative path, so `POST_PATH` is only needed for a bare key or a non-standard prefix.

Also add `Disallow: /comments-admin/` to your `robots.txt`.

</details>

## Settings

Set these in **Settings → Variables and Secrets**, or in `.dev.vars` for local testing.

| Name | Needed | What it does |
|---|---|---|
| `ADMIN_TOKEN` | Yes, for the admin page | The admin password. Use 32+ random characters (`openssl rand -hex 32`). Set it as a secret. |
| `MODERATE` | No | `true` holds every comment, `auto` scores comments and only holds ones that look like spam, unset or `false` publishes everything. |
| `AUTHOR_NAME` | No | The name on your replies from the admin page. Default `Author`. |
| `POST_PATH` | No | Where your posts live, used for links in emails and on the admin page. Default `/blog/`. |
| `RESEND_API_KEY` | No | Turns on email, together with `MAIL_FROM`. Set it as a secret. |
| `MAIL_FROM` | No | The sender address, for example `Your Name <comments@yourdomain.com>`. Its domain must be verified in Resend. |
| `OWNER_EMAIL` | No | Where to send a heads-up for each new comment. |
| `IP_SALT` | No | Optional secret salt for the rate-limit IP hash. Changing it only resets the current rate-limit window. |

With `RESEND_API_KEY` and `MAIL_FROM` set, readers see an "Email me when someone replies" box. Without them, the box is hidden and no email is sent.

## Theme it

The component is host-adaptive. It inherits your text colour and font, and derives surfaces, borders and bubbles from `currentColor`, so it follows a light or dark page without being told which one it is. The accent uses your `--color-accent` token when you have one, otherwise it falls back to a neutral blue that adapts to the scheme.

Set these on `.c-root` (or any parent) in your own CSS. The admin page uses the same names on `.admin`.

| Variable | Default | What it controls |
|---|---|---|
| `--c-text` | `currentColor` | Body text |
| `--c-muted` | `--color-muted`, else a 62% text tint | Timestamps, hints |
| `--c-surface` | 4% text tint | The panel |
| `--c-inset` | 3% text tint | Inputs, avatars |
| `--c-bubble` | 5% text tint | Message bubbles, composer |
| `--c-bubble-quiet` | 3% text tint | Reply bubbles |
| `--c-border` | `--rule`, else a 16% text tint | Hairlines |
| `--c-accent` | `--color-accent`, else a neutral blue for the scheme | Buttons, links, Author label |
| `--c-accent-text` | `--color-bg`, else white or near-black | Text on the accent |
| `--c-radius` | `14px` | Panel and form corners |

For example, a light site with a blue accent:

```css
.c-root {
  --c-accent: #3b5bdb;
  --c-accent-text: #fff;
  --c-surface: #fff;
  --c-bubble: #f6f7f9;
  --c-border: #e2e4e8;
  --c-muted: #667085;
  --c-radius: 12px;
}
```

## Editing

- Limits live in `LIMITS` in `server/shared.ts`: names up to 60 characters, comments up to 3,000, 3 links, 3 comments per IP every 10 minutes, 3 seconds on page. Update the matching text and `maxlength` in `Comments.astro` if you change them.
- Spam scoring lives in `server/spam.ts`. A score of 5 or more is held in Waiting, 10 or more goes to Spam.
- Email templates live in `server/mail.ts`.
- The admin UI is `src/pages/comments-admin.astro`; the public UI is `src/components/Comments.astro`.

## Auto moderation

Set `MODERATE=auto` to publish normal comments immediately. Each comment is scored on the server after validation and before insert:

- two links, three links, or a body that is mostly a URL
- a short body containing a link
- spam phrases (crypto signals, buy followers, SEO services, casino, loans, visit my site)
- link shorteners and low-reputation TLDs
- disposable email domains
- a URL or domain used as the name
- repeated characters, excited punctuation, an all-caps body

A score of 5 or more holds the comment in Waiting. A score of 10 or more writes it straight to Spam. Scores and reasons are logged without the comment body or email. Every decision is reversible from the admin.

This is a heuristic, not a classifier. It will occasionally hold a legitimate comment with several links, and a determined spammer can look normal. The failure mode is review, never publication. Pair it with the WAF limits from `docs/waf-rate-limits.md`.

## Security notes

- **Writes require JSON and same origin.** `POST /api/comments` and the admin API reject non-JSON bodies (415) and cross-site `Origin` headers (403). JSON bodies over 16 KB are refused (413).
- **Unsubscribe and confirm links confirm first.** `GET` shows a confirmation page so mail scanners cannot change state; `POST` performs the change.
- **Security headers.** `public/_headers` sets frame denial, nosniff, no-referrer and a CSP on `/comments-admin/`, plus nosniff on `/api/*`.
- **Reply alerts are double opt-in.** `notify` stays 0 until the reader clicks the confirmation link. Alerts are capped at 25 per reply.
- **Reads and admin logins are throttled** in the worker. Cloudflare isolates are short-lived, so apply the durable WAF rules in `docs/waf-rate-limits.md` before a public launch.
- **Admin token lives in `sessionStorage`** and disappears when the tab closes. Keep third-party scripts off the admin origin.
- Names and bodies are rendered with `textContent`, and email HTML escapes comment text.

## Tests

```sh
npm test
```

The tests run the API against a fake database, so they need no Cloudflare account or network. They cover publishing, moderation modes, every spam check, validation, threads, admin actions and request hardening.

---

## Contributing

### Pull Requests
Fork the repo, make your changes, and open a pull request.

### Issues
Open an issue for bugs or feature requests.

---

## Attribution
This project was started from the open-source Astro D1 Comments template by its original author, and is maintained for HavocSec:

- [Tanvir Faisal](https://tanvirfaisal.me) - original author of the Astro D1 Comments template
- [Astro](https://astro.build)
- [Cloudflare Pages Functions](https://developers.cloudflare.com/pages/functions/) and [Cloudflare D1](https://developers.cloudflare.com/d1/)
- [Resend](https://resend.com) for optional email

## Contributors
- [Daniel Wambua](https://github.com/Daniel-wambua)
- [Tanvir Faisal](https://tanvirfaisal.me)

---

## License

> _**[HavocSec/astro-comment-system](https://github.com/Daniel-wambua/astro-comment-system)** is licensed under [MIT](https://github.com/Daniel-wambua/astro-comment-system/blob/HEAD/LICENSE) © [Tanvir Faisal](https://tanvirfaisal.me) 2026, with modifications by [Daniel Wambua](https://github.com/Daniel-wambua)._

<details>
<summary>Expand License</summary>

```
MIT License

Copyright (c) 2026 Tanvir Faisal

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is furnished
to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```

</details>

<p align="center">
  <i>© <a href="https://havocsec.dev">Daniel Wambua</a> 2026</i><br>
  <i>Licensed under <a href="https://github.com/Daniel-wambua/astro-comment-system/blob/HEAD/LICENSE">MIT</a></i><br>
  <a href="https://github.com/Daniel-wambua"><img src="https://i.ibb.co/4KtpYxb/octocat-clean-mini.png" /></a><br>
  <sup>Thanks for visiting :)</sup>
</p>
