import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { makeDb, PASSWORD } from './helpers.js';

const KEY = '00112233445566778899aabbccddeeff00112233445566778899aabbccddeeff';
let db, H, decryptField, verifyAudit, admin, rid, svc, ipN = 0;

before(async () => {
  db = await makeDb('moorly_test_public');
  Object.assign(process.env, { DATABASE_URL: db.appUrl, AUDIT_HMAC_KEY: 'test-only-key-0123456789abcdef0123456789', FIELD_ENC_KEY: KEY, TRUST_PROXY: '1' });
  ({ H } = await import('../src/api/handlers.js'));
  ({ decryptField } = await import('../src/lib/crypto.js'));
  ({ verifyAudit } = await import('../src/lib/audit.js'));
  admin = (await (await call('auth.login', { body: { email: 'admin@test.local', password: PASSWORD } })).json()).token;
  rid = (await (await call('resources.create', { token: admin, body: { name: 'Chair 1', tz: 'Europe/London', bufferMinutes: 0 } })).json()).id;
  svc = (await (await call('services.create', { token: admin, params: { id: rid }, body: { name: 'Cut + beard', durationMinutes: 45 } })).json()).id;
  await call('availability.set', { token: admin, params: { id: rid }, body: { rules: [1, 2, 3, 4, 5].map((weekday) => ({ weekday, start: '09:00', end: '12:00' })) } });
});
after(async () => { await db?.owner.end(); await (await import('../src/lib/db.js')).getPool().end(); });

function call(key, { token, body, params, query = '', ip } = {}) {
  const h = { 'content-type': 'application/json', 'x-forwarded-for': ip ?? `10.2.0.${++ipN % 250}` };
  if (token) h.authorization = `Bearer ${token}`;
  return H[key](new Request(`http://localhost/api/x${query}`, { method: 'POST', headers: h, body: body === undefined ? undefined : JSON.stringify(body) }), { params: Promise.resolve(params ?? {}) });
}
const slots = async (date = '2027-03-01') => (await call('public.slots', { query: `?resourceId=${rid}&serviceId=${svc}&from=${date}&to=${date}` })).json();

test('a resource is invisible to the public until an admin opens it', async () => {
  for (const [key, opt] of [['public.resource', { params: { id: rid } }], ['public.slots', { query: `?resourceId=${rid}&serviceId=${svc}&from=2027-03-01&to=2027-03-01` }],
    ['public.hold', { body: { resourceId: rid, serviceId: svc, startsAt: '2027-03-01T09:00:00Z' } }]])
    assert.equal((await call(key, opt)).status, 404, key);
  assert.equal((await call('resources.update', { token: admin, params: { id: rid }, body: { publicBooking: 'yes' } })).status, 422);
  assert.equal((await call('resources.update', { token: admin, params: { id: rid }, body: { publicBooking: true } })).status, 200);
  const pub = await (await call('public.resource', { params: { id: rid } })).json();
  assert.deepEqual([pub.name, pub.tz, pub.services.map((s) => s.durationMinutes)], ['Chair 1', 'Europe/London', [45]]);
  assert.ok(!('bufferMinutes' in pub), 'internal settings are not exposed');
});

test('hold, confirm with encrypted details, view and cancel through the guest link', async () => {
  const free = await slots();
  assert.equal(free.length, 4, '09:00-12:00 in 45 minute slots');
  // Only offered times can be held: 09:10 is not on the grid, 07:00 is outside opening hours.
  for (const startsAt of ['2027-03-01T09:10:00Z', '2027-03-01T07:00:00Z', '2020-01-01T09:00:00Z'])
    assert.equal((await call('public.hold', { body: { resourceId: rid, serviceId: svc, startsAt } })).status, 409, startsAt);
  const hold = await call('public.hold', { body: { resourceId: rid, serviceId: svc, startsAt: free[0].startsAt } });
  assert.equal(hold.status, 201);
  const h = await hold.json();
  assert.equal(h.token.length, 43);
  assert.equal((await slots()).length, 3, 'the held slot is gone for everyone else');
  assert.equal((await call('public.hold', { body: { resourceId: rid, serviceId: svc, startsAt: free[0].startsAt } })).status, 409, 'a second guest cannot take it');

  const stored = (await db.owner.query('SELECT guest_token_hash FROM booking WHERE guest_token_hash IS NOT NULL')).rows[0].guest_token_hash;
  assert.notEqual(stored, h.token, 'only a hash of the link token is stored');

  assert.equal((await call('public.confirm', { params: { token: h.token }, body: { name: 'Jo Guest', email: 'not-an-email' } })).status, 422);
  assert.equal((await call('public.confirm', { params: { token: 'x'.repeat(43) }, body: { name: 'Jo', email: 'jo@example.com' } })).status, 404, 'unknown token');
  const done = await call('public.confirm', { params: { token: h.token }, body: { name: 'Jo Guest', email: 'Jo@Example.com' } });
  assert.equal(done.status, 200);
  assert.equal((await done.json()).status, 'confirmed');

  const row = (await db.owner.query('SELECT id, guest_name_enc, guest_email_enc FROM booking WHERE guest_name_enc IS NOT NULL')).rows[0];
  assert.ok(row.guest_name_enc.startsWith('v1:k1:') && !row.guest_name_enc.includes('Jo') && !row.guest_email_enc.toLowerCase().includes('example'), 'stored as ciphertext');
  assert.equal(decryptField(row.guest_name_enc, `booking:${row.id}:name`), 'Jo Guest');
  assert.throws(() => decryptField(row.guest_name_enc, `booking:${row.id}:email`), 'a value moved to another field fails authentication');
  assert.throws(() => decryptField(row.guest_name_enc, `booking:999:name`), 'and so does one moved to another row');

  const staff = await (await call('bookings.get', { token: admin, params: { id: row.id } })).json();
  assert.deepEqual(staff.guestDetails, { name: 'Jo Guest', email: 'jo@example.com' }, 'staff see the decrypted details');
  const guest = await (await call('public.get', { params: { token: h.token } })).json();
  assert.deepEqual([guest.status, guest.resource.name, guest.service], ['confirmed', 'Chair 1', 'Cut + beard']);
  assert.ok(!JSON.stringify(guest).includes('Jo Guest'), 'the guest view carries no personal data');
  const list = await (await call('bookings.list', { token: admin, query: `?resourceId=${rid}` })).json();
  assert.ok(!JSON.stringify(list).includes('Jo Guest'), 'lists never carry personal data');

  assert.equal((await call('public.cancel', { params: { token: h.token } })).status, 200);
  assert.equal((await call('public.cancel', { params: { token: h.token } })).status, 409, 'already cancelled');
  assert.equal((await slots()).length, 4, 'cancelling frees the slot');
});

test('an unconfirmed hold runs out: the slot returns and a late confirm is refused', async () => {
  const free = await slots('2027-03-02');
  const h = await (await call('public.hold', { body: { resourceId: rid, serviceId: svc, startsAt: free[1].startsAt } })).json();
  await db.owner.query(`UPDATE booking SET hold_expires_at = now() - interval '1 second' WHERE guest_token_hash IS NOT NULL AND status = 'held'`);
  assert.equal((await slots('2027-03-02')).length, 4, 'stale hold no longer blocks');
  assert.equal((await call('public.confirm', { params: { token: h.token }, body: { name: 'Late Guest', email: 'late@example.com' } })).status, 409);
  assert.equal((await (await call('public.get', { params: { token: h.token } })).json()).status, 'expired');
});

test('audit trail records guest actions without personal data, and verifies', async () => {
  const { rows } = await db.owner.query(`SELECT action, payload FROM audit_log WHERE resource_id = $1 ORDER BY seq`, [rid]);
  assert.ok(rows.some((r) => r.action === 'booking.confirm' && r.payload.source === 'public'));
  assert.ok(rows.some((r) => r.action === 'booking.cancel' && r.payload.source === 'guest'));
  const text = JSON.stringify(rows);
  assert.ok(!/Jo Guest|example\.com|Late Guest/.test(text), 'no names or emails in the audit log');
  assert.equal((await verifyAudit(db.owner, rid)).ok, true);
});

test('public holds are rate limited per client', async () => {
  const free = await slots('2027-03-03');
  const codes = [];
  for (let i = 0; i < 10; i++) codes.push((await call('public.hold', { ip: '198.51.100.7', body: { resourceId: rid, serviceId: svc, startsAt: free[i % 4].startsAt } })).status);
  assert.ok(codes.includes(429), `expected a 429 after the limit, got ${codes}`);
  assert.equal(codes.filter((c) => c === 201).length, 4, 'four slots were free; the rest conflicted or were limited');
});
