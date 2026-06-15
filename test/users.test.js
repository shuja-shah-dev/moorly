import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { makeDb, PASSWORD } from './helpers.js';

let db, H, tokens, ipN = 0;

before(async () => {
  db = await makeDb('moorly_test_users');
  Object.assign(process.env, { DATABASE_URL: db.appUrl, AUDIT_HMAC_KEY: 'test-only-key-0123456789abcdef0123456789', FIELD_ENC_KEY: '00112233445566778899aabbccddeeff00112233445566778899aabbccddeeff', TRUST_PROXY: '1' });
  ({ H } = await import('../src/api/handlers.js'));
  tokens = {};
  for (const role of ['admin', 'staff']) tokens[role] = (await (await call('auth.login', { body: { email: `${role}@test.local`, password: PASSWORD } })).json()).token;
});
after(async () => { await db?.owner.end(); await (await import('../src/lib/db.js')).getPool().end(); });

function call(key, { as, token, body, params } = {}) {
  const h = { 'content-type': 'application/json', 'x-forwarded-for': `10.1.0.${++ipN % 250}` };
  if (as || token) h.authorization = `Bearer ${token ?? tokens[as]}`;
  return H[key](new Request('http://localhost/api/x', { method: 'POST', headers: h, body: body === undefined ? undefined : JSON.stringify(body) }), { params: Promise.resolve(params ?? {}) });
}

test('user management: create, role change, disable ends sessions, reset password, own password', async () => {
  const mk = (b) => call('users.create', { as: 'admin', body: b });
  assert.equal((await mk({ email: 'short@test.local', role: 'staff', password: 'tooshort' })).status, 422, 'weak password');
  assert.equal((await mk({ email: 'nope', role: 'staff', password: 'a-long-enough-pass' })).status, 422, 'bad email');
  assert.equal((await mk({ email: 'x@test.local', role: 'owner', password: 'a-long-enough-pass' })).status, 422, 'bad role');
  const made = await mk({ email: 'Newbie@Test.local', role: 'viewer', password: 'a-long-enough-pass' });
  assert.equal(made.status, 201);
  const u = await made.json();
  assert.equal(u.email, 'newbie@test.local', 'emails are stored lower case');
  assert.equal((await mk({ email: 'newbie@test.local', role: 'viewer', password: 'a-long-enough-pass' })).status, 409, 'duplicate email');
  const login = (pw = 'a-long-enough-pass') => call('auth.login', { body: { email: 'newbie@test.local', password: pw } });
  const t1 = (await (await login()).json()).token;
  assert.equal((await call('bookings.create', { token: t1, body: {} })).status, 403, 'a viewer cannot create bookings');
  assert.equal((await call('users.update', { as: 'admin', params: { id: u.id }, body: { role: 'staff' } })).status, 200);
  assert.notEqual((await call('bookings.create', { token: t1, body: {} })).status, 403, 'after the role change the same session may reach booking routes');
  assert.equal((await call('users.update', { as: 'admin', params: { id: u.id }, body: { disabled: true } })).status, 200);
  assert.equal((await call('auth.me', { token: t1 })).status, 401, 'disabling ends the session');
  assert.equal((await login()).status, 401, 'a disabled user cannot sign in');
  await call('users.update', { as: 'admin', params: { id: u.id }, body: { disabled: false } });
  assert.equal((await call('users.update', { as: 'admin', params: { id: u.id }, body: { password: 'another-long-pass-1' } })).status, 200);
  assert.equal((await login()).status, 401, 'old password no longer works');
  const t2 = (await (await login('another-long-pass-1')).json()).token;
  const t3 = (await (await login('another-long-pass-1')).json()).token;
  assert.equal((await call('auth.password', { token: t2, body: { current: 'wrong', next: 'yet-another-long-1' } })).status, 401);
  assert.equal((await call('auth.password', { token: t2, body: { current: 'another-long-pass-1', next: 'yet-another-long-1' } })).status, 200);
  assert.equal((await call('auth.me', { token: t2 })).status, 200, 'the session that changed the password stays');
  assert.equal((await call('auth.me', { token: t3 })).status, 401, 'other sessions end');
  const list = await (await call('users.list', { as: 'admin' })).json();
  assert.ok(list.length >= 3 && list.every((x) => !('passwordHash' in x) && !('password_hash' in x)), 'no hashes in the list');
  assert.equal((await call('users.update', { as: 'staff', params: { id: u.id }, body: { role: 'admin' } })).status, 403, 'staff cannot manage users');
});

test('admins cannot lock themselves out: no self change, and the last admin is protected by the database', async () => {
  const me = await (await call('auth.me', { as: 'admin' })).json();
  assert.equal((await call('users.update', { as: 'admin', params: { id: me.id }, body: { role: 'viewer' } })).status, 409, 'cannot demote yourself');
  assert.equal((await call('users.update', { as: 'admin', params: { id: me.id }, body: { disabled: true } })).status, 409, 'cannot disable yourself');
  const b = await (await call('users.create', { as: 'admin', body: { email: 'second-admin@test.local', role: 'admin', password: 'Zebra-Quartz-77-Lantern' } })).json();
  const tb = (await (await call('auth.login', { body: { email: 'second-admin@test.local', password: 'Zebra-Quartz-77-Lantern' } })).json()).token;
  assert.equal((await call('users.update', { token: tb, params: { id: me.id }, body: { disabled: true } })).status, 200, 'a second admin can disable the first');
  assert.equal((await call('users.update', { token: tb, params: { id: b.id }, body: { disabled: true } })).status, 409, 'and cannot disable itself');
  // Now the second admin is the only active one: the database refuses to demote it, whoever asks.
  await assert.rejects(db.owner.query(`UPDATE app_user SET role = 'staff' WHERE id = $1`, [b.id]), { code: '23514' });
});

test('system audit chain records user events without emails, and verifies; tampering is detected', async () => {
  const tok = (await (await call('auth.login', { body: { email: 'second-admin@test.local', password: 'Zebra-Quartz-77-Lantern' } })).json()).token;
  assert.equal((await (await call('audit.verify', { token: tok, params: { id: 'system' } })).json()).ok, true);
  const log = await (await call('audit.list', { token: tok, params: { id: 'system' } })).json();
  const actions = new Set(log.map((r) => r.action));
  for (const a of ['user.create', 'user.role_change', 'user.disable', 'user.enable', 'user.password_reset', 'user.password_change', 'user.login'])
    assert.ok(actions.has(a), `system audit has ${a}`);
  assert.ok(!JSON.stringify(log).includes('@test.local'), 'no email addresses in the audit trail');
  for (let i = 0; i < 5; i++) await call('auth.login', { body: { email: 'staff@test.local', password: 'wrong-wrong-wrong' } });
  const after = await (await call('audit.list', { token: tok, params: { id: 'system' } })).json();
  assert.ok(after.some((r) => r.action === 'user.lockout'), 'a lockout is recorded');
  await db.owner.query(`UPDATE audit_log SET payload = '{"role":"admin"}' WHERE id = (SELECT min(id) FROM audit_log WHERE resource_id IS NULL AND action = 'user.create')`);
  assert.equal((await (await call('audit.verify', { token: tok, params: { id: 'system' } })).json()).ok, false);
});
