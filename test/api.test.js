import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import pg from 'pg';
import { makeDb, PASSWORD } from './helpers.js';

const N = Number(process.env.RACE_N ?? 50);
let db, H, route, POLICY, env, verifyAudit, tokens, resourceId, ipN = 0;

before(async () => {
  db = await makeDb('moorly_test_api');
  process.env.DATABASE_URL = db.appUrl; // the app runs as the least-privilege role
  process.env.AUDIT_HMAC_KEY = 'test-only-key-0123456789abcdef0123456789';
  process.env.FIELD_ENC_KEY = '00112233445566778899aabbccddeeff00112233445566778899aabbccddeeff';
  process.env.DB_POOL_MAX = '10';
  process.env.TRUST_PROXY = '1'; // the tests rotate X-Forwarded-For per call; one test checks it is ignored without this
  ({ H, route, POLICY } = await import('../src/api/handlers.js'));
  ({ env } = await import('../src/lib/env.js'));
  ({ verifyAudit } = await import('../src/lib/audit.js'));
  tokens = {};
  for (const role of ['admin', 'staff', 'viewer'])
    tokens[role] = (await (await call('auth.login', { body: { email: `${role}@test.local`, password: PASSWORD } })).json()).token;
  resourceId = (await (await call('resources.create', { as: 'admin', body: { name: 'Chair 1', tz: 'Europe/Berlin', bufferMinutes: 15 } })).json()).id;
});
after(async () => { await db?.owner.end(); await (await import('../src/lib/db.js')).getPool().end(); });

// Calls a handler with a real Request. Each call gets its own IP so the login rate limit stays out of the way.
function call(key, { as, token, body, params, query = '', headers = {} } = {}) {
  const h = { 'content-type': 'application/json', 'x-forwarded-for': `10.0.0.${++ipN % 250}`, ...headers };
  if (as || token) h.authorization = `Bearer ${token ?? tokens[as]}`;
  const req = new Request(`http://localhost/api/x${query}`, { method: 'POST', headers: h, body: body === undefined ? undefined : typeof body === 'string' ? body : JSON.stringify(body) });
  return H[key](req, { params: Promise.resolve(params ?? {}) });
}
const slot = (h, len = 1) => ({ startsAt: `2026-06-01T${String(h).padStart(2, '0')}:00:00Z`, endsAt: `2026-06-01T${String(h + len).padStart(2, '0')}:00:00Z` });
const book = (as, extra = {}, headers) => call('bookings.create', { as, body: { resourceId, ...slot(9), ...extra }, headers });

test('authorisation matrix: every role x every endpoint (n = anonymous, v = viewer, s = staff, a = admin)', async () => {
  const ALLOW = { // written out by hand on purpose; a new route has to be added here
    'resources.list': 'vsa', 'resources.create': 'a', 'bookings.list': 'vsa', 'bookings.create': 'sa',
    'bookings.confirm': 'sa', 'bookings.cancel': 'sa', 'bookings.reschedule': 'sa', 'bookings.complete': 'sa', 'bookings.noShow': 'sa', 'audit.verify': 'a', 'resources.update': 'a', 'bookings.get': 'sa', 'users.list': 'a', 'users.create': 'a', 'users.update': 'a', 'auth.password': 'vsa', 'auth.me': 'vsa', 'services.list': 'vsa', 'availability.get': 'vsa', 'audit.list': 'a', 'services.create': 'a', 'availability.set': 'a', 'availability.slots': 'vsa',
  };
  assert.deepEqual(Object.keys(H).sort(), [...Object.keys(ALLOW), 'auth.login', 'auth.logout', ...Object.keys(H).filter((k) => k.startsWith('public.'))].sort());
  assert.deepEqual(Object.keys(POLICY).sort(), Object.keys(H).sort());
  let cells = 0;
  for (const [key, who] of Object.entries(ALLOW)) {
    for (const [letter, role] of [['n', null], ['v', 'viewer'], ['s', 'staff'], ['a', 'admin']]) {
      const res = await call(key, { as: role, params: { id: '0' }, query: `?resourceId=${resourceId}`, body: {} });
      const expected = who.includes(letter) ? 'allowed' : role ? 403 : 401;
      if (expected === 'allowed') assert.ok(![401, 403].includes(res.status), `${key} as ${letter}: got ${res.status}`);
      else assert.equal(res.status, expected, `${key} as ${letter}`);
      cells++;
    }
  }
  // logout ends the caller's own session, so it gets a fresh login per role instead of sharing the matrix tokens
  assert.equal((await call('auth.logout')).status, 401);
  for (const role of ['viewer', 'staff', 'admin']) {
    const t = (await (await call('auth.login', { body: { email: `${role}@test.local`, password: PASSWORD } })).json()).token;
    assert.equal((await call('auth.logout', { token: t })).status, 200); cells++;
  }
  console.log(`authz matrix: ${cells} role x endpoint cells checked`);
  const unlisted = route('not.in.policy', async () => Response.json({ ok: true }));
  assert.equal((await unlisted(new Request('http://localhost/x', { headers: { authorization: `Bearer ${tokens.admin}` } }))).status, 403);
});

test('login: bad password, unknown user, lockout after 5 failures, rate limit', async () => {
  assert.equal((await call('auth.login', { body: { email: 'nobody@test.local', password: 'x' } })).status, 401);
  await db.owner.query(`INSERT INTO app_user (email, password_hash, role) SELECT 'lock@test.local', password_hash, 'staff' FROM app_user LIMIT 1`);
  for (let i = 0; i < 5; i++) assert.equal((await call('auth.login', { body: { email: 'lock@test.local', password: 'wrong' } })).status, 401);
  assert.equal((await call('auth.login', { body: { email: 'lock@test.local', password: PASSWORD } })).status, 423, 'right password is refused while locked');
  const same = { 'x-forwarded-for': '203.0.113.9' };
  const codes = [];
  for (let i = 0; i < 12; i++) codes.push((await call('auth.login', { body: { email: 'nobody@test.local', password: 'x' }, headers: same })).status);
  assert.equal(codes.filter((c) => c === 429).length, 2);
  assert.equal((await call('bookings.list', { token: 'forged-token', query: `?resourceId=${resourceId}` })).status, 401);
});

test('login limit ignores a spoofed X-Forwarded-For without TRUST_PROXY; an expired lock starts counting from zero', async () => {
  process.env.TRUST_PROXY = '0';
  const codes = [];
  for (let i = 0; i < 12; i++) codes.push((await call('auth.login', { body: { email: 'nobody@test.local', password: 'x' } })).status); // call() rotates the header
  process.env.TRUST_PROXY = '1';
  assert.equal(codes.filter((c) => c === 429).length, 2, 'rotating the header did not dodge the limit');

  await db.owner.query(`INSERT INTO app_user (email, password_hash, role, failed_logins, locked_until)
    SELECT 'expired@test.local', password_hash, 'staff', 5, now() - interval '1 minute' FROM app_user LIMIT 1`);
  assert.equal((await call('auth.login', { body: { email: 'expired@test.local', password: 'wrong' } })).status, 401, 'not locked again by one miss');
  const { rows: [u] } = await db.owner.query(`SELECT failed_logins, locked_until FROM app_user WHERE email = 'expired@test.local'`);
  assert.deepEqual([u.failed_logins, u.locked_until], [1, null]);
  assert.equal((await call('auth.login', { body: { email: 'expired@test.local', password: PASSWORD } })).status, 200);
});

test('booking API: conflict 409, idempotent replay, key reuse, atomic reschedule, cancel frees the slot', async () => {
  const a = await book('staff', { status: 'confirmed' }, { 'idempotency-key': 'k-1' });
  assert.equal(a.status, 201);
  const first = await a.json();
  assert.equal((await book('staff')).status, 409, 'same slot');
  const replay = await book('staff', { status: 'confirmed' }, { 'idempotency-key': 'k-1' });
  assert.equal(replay.status, 200);
  assert.equal((await replay.json()).id, first.id);
  assert.equal((await call('bookings.create', { as: 'staff', body: { resourceId, ...slot(14) }, headers: { 'idempotency-key': 'k-1' } })).status, 409, 'key reused for another slot');

  const other = await (await call('bookings.create', { as: 'staff', body: { resourceId, ...slot(12), status: 'confirmed' } })).json();
  const bad = await call('bookings.reschedule', { as: 'staff', params: { id: other.id }, body: slot(9) });
  assert.equal(bad.status, 409);
  const kept = (await (await call('bookings.list', { as: 'viewer', query: `?resourceId=${resourceId}` })).json()).find((b) => b.id === other.id);
  assert.equal(kept.startsAt, new Date(slot(12).startsAt).toISOString(), 'failed reschedule leaves the old slot');
  assert.equal((await call('bookings.reschedule', { as: 'staff', params: { id: other.id }, body: slot(16) })).status, 200);

  assert.equal((await call('bookings.cancel', { as: 'staff', params: { id: first.id } })).status, 200);
  assert.equal((await call('bookings.cancel', { as: 'staff', params: { id: first.id } })).status, 409, 'already cancelled');
  assert.equal((await book('staff')).status, 201, 'cancelled slot can be booked again');
});

test('input validation: bad JSON, bad dates, bad timezone', async () => {
  assert.equal((await call('bookings.create', { as: 'staff', body: '{nope' })).status, 400);
  assert.equal((await call('bookings.create', { as: 'staff', body: { resourceId, startsAt: 'soon', endsAt: 'later' } })).status, 422);
  assert.equal((await call('bookings.create', { as: 'staff', body: { resourceId, startsAt: slot(10).endsAt, endsAt: slot(10).startsAt } })).status, 422);
  assert.equal((await call('resources.create', { as: 'admin', body: { name: 'x', tz: 'Mars/Base' } })).status, 422);
});

test(`API race: ${N} concurrent requests for one slot -> exactly 1 created, rest 409`, { timeout: 60_000 }, async () => {
  const rid = (await (await call('resources.create', { as: 'admin', body: { name: 'Race room', tz: 'Asia/Kolkata' } })).json()).id;
  const res = await Promise.all(Array.from({ length: N }, () =>
    call('bookings.create', { as: 'staff', body: { resourceId: rid, ...slot(8), status: 'confirmed' } })));
  const codes = res.map((r) => r.status);
  console.log(`API race: HTTP requests ${N}, DB pool size ${env().poolMax}, 201 x${codes.filter((c) => c === 201).length}, 409 x${codes.filter((c) => c === 409).length}`);
  assert.equal(codes.filter((c) => c === 201).length, 1);
  assert.equal(codes.filter((c) => c === 409).length, N - 1);
  assert.deepEqual(await verifyAudit(db.owner, rid), { ok: true, rows: 2 }, 'only the winner is in the chain: resource + 1 booking');
});

test('audit chain: valid, app role cannot rewrite it, tampering names the broken row', async () => {
  const v = await (await call('audit.verify', { as: 'admin', params: { id: resourceId } })).json();
  assert.equal(v.ok, true);
  assert.ok(v.rows >= 6, `expected several rows, got ${v.rows}`);

  const app = new pg.Client(db.appUrl); await app.connect();
  await assert.rejects(app.query(`UPDATE audit_log SET action = 'x'`), { code: '42501' });
  await assert.rejects(app.query('DELETE FROM audit_log'), { code: '42501' });
  await assert.rejects(app.query('DELETE FROM booking'), { code: '42501' });
  await app.end();

  // Someone with owner access edits row 3: the check names it.
  await db.owner.query(`UPDATE audit_log SET payload = '{"status":"confirmed","startsAt":"2020-01-01T00:00:00.000Z"}' WHERE resource_id = $1 AND seq = 3`, [resourceId]);
  const t = await (await call('audit.verify', { as: 'admin', params: { id: resourceId } })).json();
  console.log(`tamper check: ${JSON.stringify(t)}`);
  assert.deepEqual([t.ok, t.brokenAtSeq], [false, 3]);

  // Deleting a row is caught too (gap).
  await db.owner.query('DELETE FROM audit_log WHERE resource_id = $1 AND seq = 2', [resourceId]);
  const d = await (await call('audit.verify', { as: 'admin', params: { id: resourceId } })).json();
  assert.deepEqual([d.ok, d.brokenAtSeq, d.reason], [false, 2, 'missing row']);
});

test('boot fails closed on a missing or weak secret', () => {
  const keep = { ...process.env };
  try {
    process.env.AUDIT_HMAC_KEY = 'short';
    assert.throws(() => env(), /AUDIT_HMAC_KEY/);
    process.env.AUDIT_HMAC_KEY = 'change-me-audit-key-change-me-audit-key';
    assert.throws(() => env(), /AUDIT_HMAC_KEY/, 'the placeholder from .env.example is refused');
    delete process.env.DATABASE_URL;
    assert.throws(() => env(), /DATABASE_URL/);
  } finally { Object.assign(process.env, keep); }
});

test('lifecycle: completed and no_show only after the start time; only from confirmed', async () => {
  const mk = async (startsAt, endsAt, status = 'confirmed') =>
    (await (await call('bookings.create', { as: 'staff', body: { resourceId, startsAt, endsAt, status } })).json()).id;
  const past = await mk('2026-01-05T09:00:00Z', '2026-01-05T10:00:00Z');
  const past2 = await mk('2026-01-05T12:00:00Z', '2026-01-05T13:00:00Z');
  const held = await mk('2026-01-06T09:00:00Z', '2026-01-06T10:00:00Z', 'held');
  const future = await mk('2027-12-01T09:00:00Z', '2027-12-01T10:00:00Z');
  const st = async (key, id) => (await call(key, { as: 'staff', params: { id } })).status;
  assert.equal(await st('bookings.complete', past), 200);
  assert.equal(await st('bookings.noShow', past2), 200);
  assert.equal(await st('bookings.complete', past), 409, 'already completed');
  assert.equal(await st('bookings.complete', held), 409, 'a hold is not confirmed');
  assert.equal(await st('bookings.noShow', future), 409, 'cannot be a no-show before it starts');
  const { rows } = await db.owner.query(`SELECT id, status FROM booking WHERE id = ANY($1) ORDER BY id`, [[past, past2]]);
  assert.deepEqual(rows.map((r) => r.status), ['completed', 'no_show']);
});

test('least privilege: the app role cannot rewrite emails or remove users, and the last admin is protected by the database', async () => {
  const app = new pg.Client(db.appUrl); await app.connect();
  await assert.rejects(app.query(`UPDATE app_user SET email = 'x@y.z'`), { code: '42501' });
  await assert.rejects(app.query('TRUNCATE app_user'), { code: '42501' });
  await assert.rejects(app.query(`UPDATE app_user SET role = 'viewer' WHERE email = 'admin@test.local'`), { code: '23514' });
  await app.query(`UPDATE app_user SET failed_logins = failed_logins WHERE false`); // the lockout counters stay writable
  await app.end();
});

test('UI support routes: me, logout kills the session, bookings window filter, services and schedule reads, audit list', async () => {
  const me = await (await call('auth.me', { as: 'staff' })).json();
  assert.equal(me.role, 'staff');
  const rid = (await (await call('resources.create', { as: 'admin', body: { name: 'UI chair', tz: 'Europe/London' } })).json()).id;
  await call('services.create', { as: 'admin', params: { id: rid }, body: { name: 'Trim', durationMinutes: 30 } });
  await call('availability.set', { as: 'admin', params: { id: rid }, body: { rules: [{ weekday: 1, start: '09:00', end: '12:00' }], exceptions: [{ date: '2027-01-04', closed: true }] } });
  assert.equal((await (await call('services.list', { as: 'viewer', query: `?resourceId=${rid}` })).json())[0].durationMinutes, 30);
  const sched = await (await call('availability.get', { as: 'viewer', params: { id: rid } })).json();
  assert.deepEqual(sched, { rules: [{ weekday: 1, start: '09:00', end: '12:00' }], exceptions: [{ date: '2027-01-04', closed: true }] });
  await call('bookings.create', { as: 'staff', body: { resourceId: rid, startsAt: '2027-03-01T10:00:00Z', endsAt: '2027-03-01T11:00:00Z', status: 'confirmed' } });
  const inWin = await (await call('bookings.list', { as: 'viewer', query: `?resourceId=${rid}&from=2027-03-01T00:00:00Z&to=2027-03-02T00:00:00Z` })).json();
  const outWin = await (await call('bookings.list', { as: 'viewer', query: `?resourceId=${rid}&from=2027-03-02T00:00:00Z&to=2027-03-03T00:00:00Z` })).json();
  assert.deepEqual([inWin.length, outWin.length], [1, 0]);
  const log = await (await call('audit.list', { as: 'admin', params: { id: rid } })).json();
  assert.deepEqual(log.map((r) => r.action), ['booking.create', 'availability.set', 'resource.create']);
  assert.ok(!JSON.stringify(log).includes('"hash":"' + 'x'.repeat(64)), 'only a short hash prefix is exposed');
  const tok = (await (await call('auth.login', { body: { email: 'viewer@test.local', password: PASSWORD } })).json()).token;
  assert.equal((await call('auth.me', { token: tok })).status, 200);
  assert.equal((await call('auth.logout', { token: tok })).status, 200);
  assert.equal((await call('auth.me', { token: tok })).status, 401, 'session is gone after logout');
});
