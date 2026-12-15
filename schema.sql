-- Run once against your D1 database:
--   npx wrangler d1 execute comments --remote --file=schema.sql
-- or paste it into Cloudflare dashboard → Storage & Databases → D1 → your database → Console.
CREATE TABLE IF NOT EXISTS comments (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  post        TEXT    NOT NULL,              -- the post's slug
  parent_id   INTEGER,                       -- set when it's a reply (threads are one level deep)
  name        TEXT    NOT NULL,
  email       TEXT,                          -- optional, never shown publicly
  body        TEXT    NOT NULL,
  is_author   INTEGER NOT NULL DEFAULT 0,    -- 1 = written by you from the admin page
  status      TEXT    NOT NULL DEFAULT 'pending',  -- pending | approved
  ip_hash     TEXT,                          -- hashed IP, only used for rate limiting
  notify      INTEGER NOT NULL DEFAULT 0,    -- 1 = wants an email when someone replies
  unsub_token TEXT,                          -- one-click unsubscribe link token
  created_at  TEXT    NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
);
CREATE INDEX IF NOT EXISTS idx_comments_post ON comments (post, status, created_at);
CREATE INDEX IF NOT EXISTS idx_comments_ip   ON comments (ip_hash, created_at);
