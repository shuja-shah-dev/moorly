// Synthetic data only. Repeatable: Postgres random() is seeded with setseed(). Everything is one set-based INSERT ... SELECT per table.
// Rows made here skip the audit chain on purpose (they are fixtures, not user actions), so only verify the audit chain of resources made through the API.
// Usage: node --env-file=.env scripts/seed.js [--resources 100] [--bookings 100000] [--seed 0.42] [--reset]
import pg from 'pg';

const arg = (k, d) => { const i = process.argv.indexOf(`--${k}`); return i > 0 ? process.argv[i + 1] : d; };
const N = Number(arg('resources', 100)), TOTAL = Number(arg('bookings', 100_000)), SEED = Number(arg('seed', 0.42));
const PER = Math.floor(TOTAL / N); // 30 min bookings on a 1 hour grid, 8 per day: at most 2920 per resource per year
if (PER > 2920) { console.error(`at most 2920 bookings per resource (got ${PER}); raise --resources`); process.exit(1); }
if (!process.env.ADMIN_DATABASE_URL) { console.error('ADMIN_DATABASE_URL is not set (see .env.example)'); process.exit(1); }

const c = new pg.Client(process.env.ADMIN_DATABASE_URL);
await c.connect();
const LIKE = 'Synthetic resource %';
const { rows: [{ n: existing }] } = await c.query('SELECT count(*)::int AS n FROM resource WHERE name LIKE $1', [LIKE]);
if (existing && !process.argv.includes('--reset')) { console.error(`${existing} synthetic resources already exist; pass --reset to replace them`); process.exit(1); }
const t0 = Date.now();
await c.query('BEGIN');
if (existing) {
  for (const t of ['booking', 'availability_rule', 'service'])
    await c.query(`DELETE FROM ${t} WHERE resource_id IN (SELECT id FROM resource WHERE name LIKE $1)`, [LIKE]);
  await c.query('DELETE FROM resource WHERE name LIKE $1', [LIKE]);
}
await c.query('SELECT setseed($1)', [SEED]);
await c.query(`INSERT INTO resource (name, tz, buffer_minutes)
  SELECT 'Synthetic resource ' || i,
         (ARRAY['Europe/Berlin','America/New_York','Australia/Sydney','Asia/Kolkata','Europe/London','America/Los_Angeles','Asia/Tokyo','Africa/Johannesburg'])[1 + floor(random() * 8)::int],
         (ARRAY[0, 0, 10, 15, 30])[1 + floor(random() * 5)::int]
  FROM generate_series(1, $1) i`, [N]);
await c.query(`INSERT INTO availability_rule (resource_id, weekday, start_local, end_local)
  SELECT id, d, '09:00', '17:00' FROM resource, generate_series(1, 7) d WHERE name LIKE $1`, [LIKE]);
await c.query(`INSERT INTO service (resource_id, name, duration_minutes) SELECT id, 'Synthetic 30 min', 30 FROM resource WHERE name LIKE $1`, [LIKE]);
// slot index k = (j*7 + offset) mod 2920 is unique per resource because gcd(7, 2920) = 1; k -> day k/8, local hour 9 + k%8
await c.query(`INSERT INTO booking (resource_id, status, starts_at, ends_at)
  SELECT r.id, y.st, x.s, x.s + interval '30 minutes'
  FROM (SELECT id, tz, floor(random() * 2920)::int AS off FROM resource WHERE name LIKE $1) r
  CROSS JOIN LATERAL generate_series(0, $2::int - 1) j
  CROSS JOIN LATERAL (SELECT ((date '2027-01-01' + (((j * 7 + r.off) % 2920) / 8)) + time '09:00' + ((j * 7 + r.off) % 8) * interval '1 hour') AT TIME ZONE r.tz AS s) x
  CROSS JOIN LATERAL (SELECT (ARRAY['confirmed','confirmed','confirmed','confirmed','cancelled','completed'])[1 + floor(random() * 6)::int]::booking_status AS st) y`, [LIKE, PER]);
await c.query('COMMIT');
await c.query('VACUUM ANALYZE booking');
const { rows: [r] } = await c.query(`SELECT count(*)::int AS n FROM booking b JOIN resource r ON r.id = b.resource_id WHERE r.name LIKE $1`, [LIKE]);
console.log(`seeded ${N} resources, ${r.n} bookings in ${((Date.now() - t0) / 1000).toFixed(1)}s (seed ${SEED})`);
await c.end();
