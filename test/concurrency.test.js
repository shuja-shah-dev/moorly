// Runs N concurrent same-slot bookings against the naive table and the constrained table.
// Uses its own database (moorly_test) and leaves the rows behind, so they can be checked in Adminer.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import pg from 'pg';

const URL = process.env.ADMIN_DATABASE_URL ?? 'postgres://moorly:moorly_dev_only@127.0.0.1:5433/moorly';
const N = Number(process.env.RACE_N ?? 50);
const SLOT = ['2026-03-29 09:00+00', '2026-03-29 10:00+00'];
const testUrl = (db) => { const u = new globalThis.URL(URL); u.pathname = '/' + db; return u.href; };

let db, resourceId;

before(async () => {
  const admin = new pg.Client(URL);
  await admin.connect();
  await admin.query('DROP DATABASE IF EXISTS moorly_test WITH (FORCE)');
  await admin.query('CREATE DATABASE moorly_test');
  await admin.end();
  db = new pg.Client(testUrl('moorly_test'));
  await db.connect();
  await db.query(await readFile(new globalThis.URL('../prisma/migrations/0001_init/migration.sql', import.meta.url), 'utf8'));
  ({ rows: [{ id: resourceId }] } = await db.query(
    `INSERT INTO resource (name, tz, buffer_minutes) VALUES ('Chair 1', 'Europe/Berlin', 15) RETURNING id`));
});
after(() => db?.end());

// Opens N real connections first, so connection setup does not spread the requests out.
async function race(attempt) {
  const clients = Array.from({ length: N }, () => new pg.Client(testUrl('moorly_test')));
  await Promise.all(clients.map((c) => c.connect()));
  let arrived = 0, release;
  const gate = new Promise((r) => (release = r));
  const barrier = () => (++arrived === N && release(), gate);
  try {
    return await Promise.allSettled(clients.map((c) => attempt(c, barrier)));
  } finally {
    await Promise.all(clients.map((c) => c.end()));
  }
}

const insert = (c, table) => c.query(
  `INSERT INTO ${table} (resource_id, status, starts_at, ends_at) VALUES ($1, 'confirmed', $2, $3)`,
  [resourceId, ...SLOT]);

// Check-then-insert. With the barrier, every check runs before any insert.
const naive = (useBarrier) => async (c, barrier) => {
  let rowCount;
  try { // a failing check must still reach the barrier, or the other clients wait for it forever
    ({ rowCount } = await c.query(
      `SELECT 1 FROM demo_booking_naive WHERE resource_id = $1 AND status IN ('held','confirmed')
         AND blocked && tstzrange($2, $3, '[)')`, [resourceId, ...SLOT]));
  } finally { if (useBarrier) await barrier(); }
  if (rowCount) throw new Error('slot taken');
  await insert(c, 'demo_booking_naive');
};

const overlapping = async (table) => (await db.query(
  `SELECT count(*)::int AS n FROM ${table} WHERE resource_id = $1 AND blocked && tstzrange($2, $3, '[)')`,
  [resourceId, ...SLOT])).rows[0].n;

test(`naive check-then-insert double-books (N=${N}, all checks before any insert)`, { timeout: 60_000 }, async () => {
  await race(naive(true));
  const n = await overlapping('demo_booking_naive');
  console.log(`naive, barrier:    ${n}/${N} overlapping rows`);
  assert.ok(n > 1, `expected a double-booking, got ${n}`);
});

test(`naive without a barrier, timing as it falls (reported, not asserted)`, { timeout: 60_000 }, async () => {
  await db.query('TRUNCATE demo_booking_naive');
  await race(naive(false));
  console.log(`naive, no barrier: ${await overlapping('demo_booking_naive')}/${N} overlapping rows`);
});

test(`exclusion constraint admits exactly 1 of N=${N}, the rest get 23P01`, { timeout: 60_000 }, async () => {
  const results = await race(async (c, barrier) => { await barrier(); await insert(c, 'demo_booking_correct'); });
  const ok = results.filter((r) => r.status === 'fulfilled').length;
  const codes = new Set(results.filter((r) => r.status === 'rejected').map((r) => r.reason.code));
  console.log(`correct:           ${ok}/${N} succeeded, rejected codes: ${[...codes]}`);
  assert.equal(ok, 1);
  assert.deepEqual([...codes], ['23P01']);
  assert.equal(await overlapping('demo_booking_correct'), 1);
});

test('constraint edges: buffer, back-to-back, cancelled, held, blocked cannot be forged', async () => {
  const add = (s, e, status = 'confirmed') => db.query(
    `INSERT INTO booking (resource_id, status, starts_at, ends_at) VALUES ($1, $2, $3, $4) RETURNING id`,
    [resourceId, status, s, e]);
  const { rows: [{ id }] } = await add('2026-03-29 12:00+00', '2026-03-29 13:00+00');
  // 15 min buffer: 13:00 is inside the turnaround, 13:15 is not ('[)' half-open).
  await assert.rejects(add('2026-03-29 13:00+00', '2026-03-29 14:00+00'), { code: '23P01' });
  await add('2026-03-29 13:15+00', '2026-03-29 14:00+00');
  await add('2026-03-29 12:30+00', '2026-03-29 12:45+00', 'cancelled');
  await assert.rejects(add('2026-03-29 12:30+00', '2026-03-29 12:45+00', 'held'), { code: '23P01' });
  // Hand-written `blocked` is overwritten by the trigger.
  await db.query(`UPDATE booking SET blocked = 'empty' WHERE id = $1`, [id]);
  const { rows: [r] } = await db.query(`SELECT upper(blocked) = '2026-03-29 13:15+00'::timestamptz AS ok FROM booking WHERE id = $1`, [id]);
  assert.ok(r.ok);
});
