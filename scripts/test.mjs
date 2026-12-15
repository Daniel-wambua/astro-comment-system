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

// A tiny stand-in for D1 that records every statement.
function fakeDb({ recent = 0, parent = { id: 5, parent_id: null }, changes = 1 } = {}) {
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

console.log('Passed: publishing, moderation mode, honeypot, timing, link and rate limits, validation, threads, and admin approve/edit/reply/delete.');
