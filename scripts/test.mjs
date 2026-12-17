// Tests the comments API against a fake D1 database. No Cloudflare account, network or email
// needed:  npm test
import assert from 'node:assert/strict';
import { build } from 'esbuild';

async function load(entry) {
  const { outputFiles } = await build({ entryPoints: [entry], bundle: true, write: false, platform: 'node', format: 'esm' });
  return import(`data:text/javascript;base64,${Buffer.from(outputFiles[0].text).toString('base64')}`);
}
const publicApi = await load('functions/api/comments.ts');
const adminApi = await load('functions/api/admin/comments.ts');
const unsubscribeApi = await load('functions/api/comments/unsubscribe.ts');
const confirmApi = await load('functions/api/comments/confirm.ts');

// A tiny stand-in for D1 that records every statement.
function fakeDb({ recent = 0, parent = { id: 5, parent_id: null }, changes = 1, email = null } = {}) {
  const runs = [];
  const stmt = (sql) => {
    let values = [];
    return {
      bind(...a) { values = a; return this; },
      async first() {
        if (sql.includes('COUNT(*)')) return { n: recent };
        if (sql.includes('SELECT id, parent_id')) return parent;
        if (sql.includes('SELECT status, parent_id')) return { status: 'approved', parent_id: null };
        if (sql.includes('SELECT post, parent_id, status')) return { post: 'p', parent_id: null, status: 'approved' };
        if (sql.includes('SELECT email FROM comments')) return email ? { email } : null;
        return null;
      },
      async all() { return { results: [] }; },
      async run() { runs.push({ sql, values }); return { meta: { last_row_id: 8, changes } }; },
    };
  };
  return { runs, prepare: stmt, async batch(list) { return Promise.all(list.map((s) => s.run())); } };
}

async function comment(body, { env = {}, db = fakeDb() } = {}) {
  const request = new Request('https://example.com/api/comments', {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ post: 'hello-world', name: 'Ada', body: 'A useful comment.', elapsed: 5000, ...body }),
  });
  const res = await publicApi.onRequestPost({ request, env: { DB: db, ...env }, waitUntil() {} });
  return { status: res.status, data: await res.json(), db };
}

const TOKEN = 'test-only-admin-token-123';
async function admin(body, { token = TOKEN, db = fakeDb() } = {}) {
  const request = new Request('https://example.com/api/admin/comments', {
    method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
    body: JSON.stringify(body),
  });
  const res = await adminApi.onRequestPost({ request, env: { DB: db, ADMIN_TOKEN: TOKEN, AUTHOR_NAME: 'Sam' }, waitUntil() {} });
  return { status: res.status, db };
}

// Publishing
let r = await comment({});
assert.equal(r.status, 201);
assert.equal(r.data.pending, false);
assert.equal(r.db.runs[0].values.at(-1), 'approved');
r = await comment({}, { env: { MODERATE: 'true' } });
assert.equal(r.data.pending, true);
assert.equal(r.db.runs[0].values.at(-1), 'pending');

// Auto moderation: normal comments publish, suspicious ones are held
const autoEnv = { MODERATE: 'auto' };
r = await comment({ body: 'Useful extra context at https://example.com/paper' }, { env: autoEnv });
assert.equal(r.status, 201);
assert.equal(r.data.pending, false);
assert.equal(r.db.runs[0].values.at(-1), 'approved');
r = await comment({ name: 'best-deals', body: 'Buy cheap followers https://bit.ly/x https://t.me/y' }, { env: autoEnv });
assert.equal(r.data.pending, true);
assert.equal(r.db.runs[0].values.at(-1), 'pending');
r = await comment({ name: 'seo.example.com', email: 'x@mailinator.com', body: 'CASINO!!! https://bit.ly/x https://t.me/y https://example.xyz/z' }, { env: autoEnv });
assert.equal(r.data.pending, true);
assert.equal(r.db.runs[0].values.at(-1), 'spam');

// Spam protection
r = await comment({ website: 'http://spam' });
assert.equal(r.data.pending, true); assert.equal(r.db.runs.length, 0);         // honeypot: fake success
r = await comment({ elapsed: 500 });
assert.equal(r.data.pending, true); assert.equal(r.db.runs.length, 0);         // too fast: fake success
assert.equal((await comment({ body: 'http://a http://b http://c http://d' })).status, 400);
assert.equal((await comment({}, { db: fakeDb({ recent: 3 }) })).status, 429);

// Validation
assert.equal((await comment({ name: '  ' })).status, 400);
assert.equal((await comment({ body: 'x' })).status, 400);
assert.equal((await comment({ email: 'not-an-email' })).status, 400);
assert.equal((await comment({ notify: true })).status, 400);                    // notify needs an email
assert.equal((await comment({ post: '../etc' })).status, 400);

// Replies stay one level deep
r = await comment({ parent_id: 9 }, { db: fakeDb({ parent: { id: 9, parent_id: 5 } }) });
assert.equal(r.db.runs[0].values[1], 5);
assert.equal((await comment({ parent_id: 9 }, { db: fakeDb({ parent: null }) })).status, 400);

// Admin
assert.equal((await admin({ action: 'approve', id: 1 }, { token: 'wrong-token-wrong-token-1' })).status, 401);
let a = await admin({ action: 'edit', id: 3, body: '  Fixed [link removed]  ' });
assert.equal(a.status, 200);
assert.deepEqual(a.db.runs[0].values, ['Fixed [link removed]', 3]);
assert.equal((await admin({ action: 'edit', id: 3, body: ' ' })).status, 400);
assert.equal((await admin({ action: 'edit', id: 3, body: 'x' }, { db: fakeDb({ changes: 0 }) })).status, 404);
a = await admin({ action: 'reply', id: 3, body: 'Thanks!' });
assert.equal(a.status, 200);
assert.ok(a.db.runs.some((x) => x.sql.startsWith('INSERT') && x.values.includes('Sam')));
a = await admin({ action: 'delete', id: 3 });
assert.equal(a.status, 200);
assert.equal(a.db.runs.length, 2);                                               // the comment and its replies

// Security: JSON only, same-origin writes, size cap, clean names
{
  const plain = new Request('https://example.com/api/comments', {
    method: 'POST', headers: { 'content-type': 'text/plain' },
    body: JSON.stringify({ post: 'hello-world', name: 'Ada', body: 'Hello there', elapsed: 5000 }),
  });
  const res = await publicApi.onRequestPost({ request: plain, env: { DB: fakeDb() }, waitUntil() {} });
  assert.equal(res.status, 415);                                                   // no cross-site form posts
}
{
  const cross = new Request('https://example.com/api/comments', {
    method: 'POST', headers: { 'content-type': 'application/json', origin: 'https://evil.example' },
    body: JSON.stringify({ post: 'hello-world', name: 'Ada', body: 'Hello there', elapsed: 5000 }),
  });
  const res = await publicApi.onRequestPost({ request: cross, env: { DB: fakeDb() }, waitUntil() {} });
  assert.equal(res.status, 403);
}
{
  const huge = new Request('https://example.com/api/comments', {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ post: 'hello-world', name: 'Ada', body: 'x'.repeat(17000), elapsed: 5000 }),
  });
  const res = await publicApi.onRequestPost({ request: huge, env: { DB: fakeDb() }, waitUntil() {} });
  assert.equal(res.status, 413);
}
r = await comment({ name: 'Ada\r\nBcc: victim@example.com' });
assert.equal(r.status, 201);
assert.equal(r.db.runs[0].values[2], 'Ada Bcc: victim@example.com');              // control chars removed
{
  const req = new Request('https://example.com/api/admin/comments', {
    method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${TOKEN}`, origin: 'https://evil.example' },
    body: JSON.stringify({ action: 'approve', id: 1 }),
  });
  const res = await adminApi.onRequestPost({ request: req, env: { DB: fakeDb(), ADMIN_TOKEN: TOKEN }, waitUntil() {} });
  assert.equal(res.status, 403);
}

// Reply alerts are double opt-in
r = await comment({ email: 'ada@example.com', notify: true });
assert.equal(r.status, 201);
{
  const insert = r.db.runs.find((x) => x.sql.startsWith('INSERT'));
  assert.equal(insert.values[6], 0);                                              // not subscribed yet
  assert.equal(String(insert.values[7]).length, 36);                              // confirmation token
}
{
  const token = 'd'.repeat(36);
  const db = fakeDb({ email: 'ada@example.com' });
  const get = await confirmApi.onRequestGet({
    request: new Request(`https://example.com/api/comments/confirm?t=${token}`), env: { DB: db },
  });
  assert.equal(get.status, 200);
  assert.match(await get.text(), /Turn on reply alerts/);
  assert.equal(db.runs.length, 0);                                                // scanners cannot opt in
  const post = await confirmApi.onRequestPost({
    request: new Request(`https://example.com/api/comments/confirm?t=${token}`, { method: 'POST' }), env: { DB: db },
  });
  assert.equal(post.status, 200);
  assert.match(db.runs[0].sql, /SET notify = 1/);
  assert.deepEqual(db.runs[0].values, ['ada@example.com']);
}

// Unsubscribe: GET confirms without changing anything, POST performs the change
{
  const token = 'a'.repeat(36);
  const db = fakeDb({ email: 'ada@example.com' });
  const get = await unsubscribeApi.onRequestGet({
    request: new Request(`https://example.com/api/comments/unsubscribe?t=${token}`), env: { DB: db },
  });
  assert.equal(get.status, 200);
  assert.match(await get.text(), /Stop these emails/);
  assert.equal(db.runs.length, 0);                                                 // scanners cannot unsubscribe
  const post = await unsubscribeApi.onRequestPost({
    request: new Request(`https://example.com/api/comments/unsubscribe?t=${token}`, { method: 'POST' }), env: { DB: db },
  });
  assert.equal(post.status, 200);
  assert.equal(db.runs.length, 1);
  assert.equal(db.runs[0].values[0], 'ada@example.com');
}

console.log('Passed: publishing, moderation mode, honeypot, timing, link and rate limits, validation, threads, admin actions, and request hardening.');
