import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { makeDb } from './helpers.js';

let db, H, lib, bk, verifyAudit, tokens;
const YEAR = 2027, FROM = `${YEAR}-01-01`, TO = `${YEAR}-12-31`;

before(async () => {
  db = await makeDb('moorly_test_avail');
  Object.assign(process.env, { DATABASE_URL: db.appUrl, AUDIT_HMAC_KEY: 'test-only-key-0123456789abcdef0123456789', FIELD_ENC_KEY: '00112233445566778899aabbccddeeff00112233445566778899aabbccddeeff', TRUST_PROXY: '1' });
  ({ H } = await import('../src/api/handlers.js'));
  lib = await import('../src/lib/availability.js');
  bk = await import('../src/lib/booking.js');
  ({ verifyAudit } = await import('../src/lib/audit.js'));
  tokens = {};
  for (const role of ['admin', 'viewer']) {
    const res = await H['auth.login'](new Request('http://x/', { method: 'POST', headers: { 'x-forwarded-for': role }, body: JSON.stringify({ email: `${role}@test.local`, password: 'correct horse battery' }) }));
    tokens[role] = (await res.json()).token;
  }
});
after(async () => { await db?.owner.end(); await (await import('../src/lib/db.js')).getPool().end(); });

const admin = { id: 1 };
async function resource(tz, bufferMinutes, rules, name = tz) {
  const r = await bk.createResource({ name, tz, bufferMinutes }, admin);
  await lib.setAvailability(r.id, { rules }, admin);
  return r;
}
const everyDay = (start, end) => [1, 2, 3, 4, 5, 6, 7].map((weekday) => ({ weekday, start, end }));

// ---- independent clock: Intl, not Postgres ----
const offsetMin = (tz, ms) => {
  const n = new Intl.DateTimeFormat('en-US', { timeZone: tz, timeZoneName: 'longOffset' }).formatToParts(ms).find((p) => p.type === 'timeZoneName').value;
  const m = /GMT(?:([+-])(\d\d):(\d\d))?/.exec(n);
  return m[1] ? (m[1] === '-' ? -1 : 1) * (+m[2] * 60 + +m[3]) : 0;
};
const local = (tz, ms) => {
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-GB', { timeZone: tz, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' }).formatToParts(ms).map((x) => [x.type, x.value]));
  return { date: `${p.year}-${p.month}-${p.day}`, time: `${p.hour}:${p.minute}` };
};
// Every instant in the year where the UTC offset changes, found hour by hour.
function transitions(tz) {
  const out = [];
  for (let ms = Date.UTC(YEAR, 0, 1), end = Date.UTC(YEAR + 1, 0, 1); ms < end; ms += 3_600_000) {
    const a = offsetMin(tz, ms), b = offsetMin(tz, ms + 3_600_000);
    if (a !== b) out.push({ at: ms + 3_600_000, before: a, after: b, wallBefore: local(tz, ms + 3_600_000 - 1000 * 0 + a * 0 - 1) });
  }
  return out;
}
const byLocalDate = (tz, slots) => {
  const m = new Map();
  for (const s of slots) { const l = local(tz, Date.parse(s.startsAt)); (m.get(l.date) ?? m.set(l.date, []).get(l.date)).push(l.time); }
  return m;
};

for (const tz of ['Europe/Berlin', 'America/New_York', 'Australia/Sydney', 'Asia/Kolkata']) {
  test(`${tz}: every day of ${YEAR} offers exactly the 09:00-16:00 local slots, DST days included`, async () => {
    const r = await resource(tz, 0, everyDay('09:00', '17:00'));
    const slots = await lib.availableSlots({ resourceId: r.id, from: FROM, to: TO, durationMinutes: 60 });
    const days = byLocalDate(tz, slots);
    const want = Array.from({ length: 8 }, (_, i) => `${String(9 + i).padStart(2, '0')}:00`);
    assert.equal(days.size, 365);
    for (const [d, times] of days) assert.deepEqual(times, want, `${tz} ${d}`);
    const t = transitions(tz);
    console.log(`${tz}: ${slots.length} slots, ${t.length} DST transition(s) found by Intl`);
    assert.equal(t.length, tz === 'Asia/Kolkata' ? 0 : 2);
  });
}

test('a zone whose clock changes around local midnight: gap and repeat are handled as documented', async () => {
  const candidates = ['America/Havana', 'Africa/Cairo', 'Asia/Beirut', 'America/Santiago', 'America/Asuncion'];
  // Postgres ships its own tz database. A zone is only usable for this check if both databases agree on its offsets all year
  // (they do not for Cuba in this image: Postgres has UTC-4 in January, Node UTC-5). Deployments must keep both current.
  const agrees = async (z) => {
    for (let i = 0; i < 26; i++) {
      const ms = Date.UTC(YEAR, 0, 1) + i * 14 * 86_400_000, iso = new Date(ms).toISOString();
      const { rows: [x] } = await db.owner.query(`SELECT extract(epoch FROM (($1::timestamptz AT TIME ZONE $2) - ($1::timestamptz AT TIME ZONE 'UTC'))) / 60 AS off`, [iso, z]);
      if (+x.off !== offsetMin(z, ms)) { console.log(`skipping ${z}: Postgres and Node disagree on ${iso}`); return false; }
    }
    return true;
  };
  let tz;
  for (const z of candidates)
    if (transitions(z).some((t) => t.after > t.before && local(z, t.at - 1).time === '23:59') && (await agrees(z))) { tz = z; break; }
  assert.ok(tz, 'no candidate zone has a spring-forward at local midnight in this Node tz database');
  const r = await resource(tz, 0, everyDay('00:00', '03:00'));
  const slots = await lib.availableSlots({ resourceId: r.id, from: FROM, to: TO, durationMinutes: 60 });
  const days = byLocalDate(tz, slots);
  const t = transitions(tz);
  const spring = t.find((x) => x.after > x.before), fall = t.find((x) => x.after < x.before);
  const springDay = local(tz, spring.at).date, fallDay = local(tz, fall.at - 1).date;
  console.log(`${tz}: spring-forward ${springDay}, fall-back ${fallDay}`);
  const first = (d) => slots.find((s) => local(tz, Date.parse(s.startsAt)).date === d);
  // Local 00:00 does not exist on the spring day: the window starts at the first instant after the gap.
  assert.deepEqual(days.get(springDay), ['01:00', '02:00']);
  assert.equal(Date.parse(first(springDay).startsAt), spring.at, 'first slot is the first instant after the gap');
  // The fall-back day: a start time that happens twice is read as the LATER occurrence, so the window is 3 real hours.
  assert.equal(days.get(fallDay).length, 3, 'repeated start time resolves to the later occurrence');
  for (const [d, times] of days) if (d !== springDay) assert.equal(times.length, 3, d);
  // Slots on every day are contiguous real time with no overlap.
  for (let i = 1; i < slots.length; i++) assert.ok(Date.parse(slots[i].startsAt) >= Date.parse(slots[i - 1].endsAt));
});

test('exceptions replace the weekly rules for that date; closed days offer nothing', async () => {
  const r = await resource('Europe/Berlin', 0, everyDay('09:00', '12:00'));
  await lib.setAvailability(r.id, { rules: everyDay('09:00', '12:00'), exceptions: [{ date: '2027-06-01', closed: true }, { date: '2027-06-02', start: '14:00', end: '16:00' }] }, admin);
  const days = byLocalDate('Europe/Berlin', await lib.availableSlots({ resourceId: r.id, from: '2027-05-31', to: '2027-06-03', durationMinutes: 60 }));
  assert.deepEqual([...days.keys()], ['2027-05-31', '2027-06-02', '2027-06-03']);
  assert.deepEqual(days.get('2027-06-02'), ['14:00', '15:00']);
});

test('buffer: only slots that the constraint would accept are offered, and each offered slot books', async () => {
  const r = await resource('Europe/Berlin', 30, everyDay('09:00', '12:00'));
  const q = () => lib.availableSlots({ resourceId: r.id, from: '2027-06-07', to: '2027-06-07', durationMinutes: 60 });
  const day = (h) => `2027-06-07T${String(h - 2).padStart(2, '0')}:00:00Z`; // Berlin is UTC+2 in June
  await bk.createBooking({ resourceId: r.id, startsAt: day(9), endsAt: day(10), status: 'confirmed' }, admin);
  const offered = (await q()).map((s) => local('Europe/Berlin', Date.parse(s.startsAt)).time);
  assert.deepEqual(offered, ['11:00'], '09:00 is booked; 10:00 is inside its 30 min buffer; 11:00 is the first that fits');
  for (const s of await q()) assert.equal((await bk.createBooking({ resourceId: r.id, startsAt: s.startsAt, endsAt: s.endsAt, status: 'confirmed' }, admin)).status, 'confirmed');
  await assert.rejects(bk.createBooking({ resourceId: r.id, startsAt: day(10), endsAt: day(11), status: 'confirmed' }, admin), { status: 409 });
  assert.deepEqual(await q(), []);
});

test('held bookings expire: the slot reappears, can be booked, the expiry is audited, a late confirm fails', async () => {
  const r = await resource('Europe/Berlin', 0, everyDay('09:00', '10:00'));
  const q = async () => (await lib.availableSlots({ resourceId: r.id, from: '2027-07-05', to: '2027-07-05', durationMinutes: 60 })).length;
  const held = await bk.createBooking({ resourceId: r.id, startsAt: '2027-07-05T07:00:00Z', endsAt: '2027-07-05T08:00:00Z', status: 'held' }, admin);
  assert.equal(await q(), 0, 'a live hold blocks the slot');
  await db.owner.query(`UPDATE booking SET hold_expires_at = now() - interval '1 second' WHERE id = $1`, [held.id]);
  assert.equal(await q(), 1, 'a stale hold no longer shows as taken, even before anything flips it');
  await assert.rejects(bk.confirmBooking(held.id, admin), { status: 409 }); // rolls back, so the row is flipped by the next write
  const again = await bk.createBooking({ resourceId: r.id, startsAt: '2027-07-05T07:00:00Z', endsAt: '2027-07-05T08:00:00Z', status: 'confirmed' }, admin);
  assert.equal(again.status, 'confirmed');
  const { rows: [b] } = await db.owner.query('SELECT status FROM booking WHERE id = $1', [held.id]);
  assert.equal(b.status, 'expired');
  const { rows } = await db.owner.query(`SELECT 1 FROM audit_log WHERE resource_id = $1 AND action = 'booking.expire'`, [r.id]);
  assert.equal(rows.length, 1);
  assert.equal((await verifyAudit(db.owner, r.id)).ok, true);
});

test('date-range booking: whole local days across a DST change, on the same engine', async () => {
  const r = await resource('Europe/Berlin', 0, everyDay('09:00', '17:00'));
  const stay = await bk.createBooking({ resourceId: r.id, fromDate: '2027-03-27', toDate: '2027-03-29', status: 'confirmed' }, admin);
  const [s, e] = [Date.parse(stay.startsAt), Date.parse(stay.endsAt)];
  assert.deepEqual([local('Europe/Berlin', s), local('Europe/Berlin', e)], [{ date: '2027-03-27', time: '00:00' }, { date: '2027-03-30', time: '00:00' }]);
  assert.equal((e - s) / 3_600_000, 71, '3 local days that contain the spring-forward are 71 real hours');
  const free = byLocalDate('Europe/Berlin', await lib.availableSlots({ resourceId: r.id, from: '2027-03-26', to: '2027-03-31', durationMinutes: 60 }));
  assert.deepEqual([...free.keys()], ['2027-03-26', '2027-03-30', '2027-03-31']);
  await assert.rejects(bk.createBooking({ resourceId: r.id, fromDate: '2027-03-29', toDate: '2027-03-30', status: 'confirmed' }, admin), { status: 409 });
  await assert.rejects(bk.createBooking({ resourceId: r.id, fromDate: '2027-03-30', toDate: '2027-03-29' }, admin), { status: 422 });
});

test('availability API: admin sets the schedule, viewer reads slots, bad input is 422, unknown resource 404', async () => {
  const call = (key, as, { method = 'GET', url = 'http://x/', body, params } = {}) =>
    H[key](new Request(url, { method, headers: { authorization: `Bearer ${tokens[as]}` }, body: body && JSON.stringify(body) }), { params: Promise.resolve(params ?? {}) });
  const r = await bk.createResource({ name: 'API room', tz: 'Asia/Kolkata' }, admin);
  assert.equal((await call('services.create', 'admin', { method: 'POST', params: { id: r.id }, body: { name: 'Cut', durationMinutes: 30 } })).status, 201);
  const svc = (await db.owner.query('SELECT id FROM service WHERE resource_id = $1', [r.id])).rows[0].id;
  const set = await call('availability.set', 'admin', { method: 'PUT', params: { id: r.id }, body: { rules: [{ weekday: 1, start: '10:00', end: '11:00' }] } });
  assert.equal(set.status, 200);
  const res = await call('availability.slots', 'viewer', { url: `http://x/?resourceId=${r.id}&serviceId=${svc}&from=2027-01-04&to=2027-01-04` });
  assert.deepEqual((await res.json()).map((s) => s.startsAt), ['2027-01-04T04:30:00.000Z', '2027-01-04T05:00:00.000Z']); // 10:00 and 10:30 IST
  assert.equal((await call('availability.set', 'admin', { method: 'PUT', params: { id: r.id }, body: { rules: [{ weekday: 1, start: '10:00', end: '12:00' }, { weekday: 1, start: '11:00', end: '13:00' }] } })).status, 422, 'overlapping windows');
  assert.equal((await call('availability.set', 'admin', { method: 'PUT', params: { id: r.id }, body: { rules: [{ weekday: 9, start: '10:00', end: '11:00' }] } })).status, 422);
  assert.equal((await call('availability.slots', 'viewer', { url: `http://x/?resourceId=${r.id}&from=2027-01-01&to=2029-01-01&durationMinutes=30` })).status, 422, 'range too long');
  assert.equal((await call('availability.slots', 'viewer', { url: `http://x/?resourceId=999999&from=2027-01-01&to=2027-01-02&durationMinutes=30` })).status, 404);
});

test('policy for local times that do not exist or happen twice (Berlin 2027), asserted rather than assumed', async () => {
  const at = async (ts) => (await db.owner.query(`SELECT ($1::timestamp AT TIME ZONE 'Europe/Berlin') AS t`, [ts])).rows[0].t.toISOString();
  // 2027-03-28: 02:00 CET jumps to 03:00 CEST, so 02:30 never happens. It reads as 02:30 CET = 01:30Z (03:30 local).
  assert.equal(await at('2027-03-28 02:30'), '2027-03-28T01:30:00.000Z');
  // 2027-10-31: 03:00 CEST falls back to 02:00 CET, so 02:30 happens twice (00:30Z and 01:30Z). The later one is used.
  assert.equal(await at('2027-10-31 02:30'), '2027-10-31T01:30:00.000Z');
});

test('slots in the past are never offered', async () => {
  const r = await resource('Europe/Berlin', 0, everyDay('00:00', '23:59'));
  const dayMs = 86_400_000, iso = (ms) => new Date(ms).toISOString().slice(0, 10);
  const slots = await lib.availableSlots({ resourceId: r.id, from: iso(Date.now() - 2 * dayMs), to: iso(Date.now() + 2 * dayMs), durationMinutes: 60 });
  assert.ok(slots.length > 24 && slots.every((s) => Date.parse(s.startsAt) >= Date.now() - 1000));
});
