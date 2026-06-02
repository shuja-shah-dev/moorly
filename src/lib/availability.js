import { AppError, getPool, withResourceLock } from './db.js';
import { appendAudit } from './audit.js';

const TIME = /^([01]\d|2[0-3]):[0-5]\d$/;
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const rid = (v) => { if (!/^\d+$/.test(String(v))) throw new AppError(404, 'not_found'); return String(v); };
const day = (v, name) => {
  if (typeof v !== 'string' || !DATE.test(v) || Number.isNaN(Date.parse(v + 'T00:00:00Z'))) throw new AppError(422, 'invalid', `${name} must be YYYY-MM-DD`);
  return v;
};

export async function createService(resourceId, b) {
  const id = rid(resourceId), mins = b.durationMinutes;
  if (typeof b.name !== 'string' || !b.name.trim() || !Number.isInteger(mins) || mins < 1 || mins > 1440)
    throw new AppError(422, 'invalid', 'name and durationMinutes (1-1440) required');
  const { rows: [r] } = await getPool().query('SELECT 1 FROM resource WHERE id = $1', [id]);
  if (!r) throw new AppError(404, 'not_found');
  const { rows: [s] } = await getPool().query(
    'INSERT INTO service (resource_id, name, duration_minutes) VALUES ($1,$2,$3) RETURNING *', [id, b.name.trim(), mins]);
  return { id: s.id, resourceId: s.resource_id, name: s.name, durationMinutes: s.duration_minutes };
}

const noOverlap = (wins, what) => {
  const sorted = [...wins].sort((a, b) => (a.start < b.start ? -1 : 1));
  for (let i = 1; i < sorted.length; i++)
    if (sorted[i].start < sorted[i - 1].end) throw new AppError(422, 'invalid', `${what} windows overlap`);
};

// Replaces the whole weekly schedule and the exceptions in one transaction.
export async function setAvailability(resourceId, b, actor) {
  const id = rid(resourceId), rules = b.rules ?? [], exceptions = b.exceptions ?? [];
  if (!Array.isArray(rules) || !Array.isArray(exceptions)) throw new AppError(422, 'invalid', 'rules and exceptions must be arrays');
  for (const r of rules)
    if (!Number.isInteger(r?.weekday) || r.weekday < 1 || r.weekday > 7 || !TIME.test(r.start) || !TIME.test(r.end) || r.end <= r.start)
      throw new AppError(422, 'invalid', 'rule: weekday 1-7, start and end as HH:MM with end after start');
  for (const x of exceptions) {
    day(x?.date, 'exception date');
    if (!x.closed && (!TIME.test(x.start) || !TIME.test(x.end) || x.end <= x.start))
      throw new AppError(422, 'invalid', 'exception: closed:true, or start and end as HH:MM');
  }
  for (let w = 1; w <= 7; w++) noOverlap(rules.filter((r) => r.weekday === w), 'rule');
  for (const d of new Set(exceptions.map((x) => x.date))) noOverlap(exceptions.filter((x) => x.date === d && !x.closed), 'exception');
  const { rows: [r] } = await getPool().query('SELECT 1 FROM resource WHERE id = $1', [id]);
  if (!r) throw new AppError(404, 'not_found');
  return withResourceLock(id, async (c) => {
    await c.query('DELETE FROM availability_rule WHERE resource_id = $1', [id]);
    await c.query('DELETE FROM availability_exception WHERE resource_id = $1', [id]);
    for (const x of rules)
      await c.query('INSERT INTO availability_rule (resource_id, weekday, start_local, end_local) VALUES ($1,$2,$3,$4)', [id, x.weekday, x.start, x.end]);
    for (const x of exceptions)
      await c.query('INSERT INTO availability_exception (resource_id, day, start_local, end_local) VALUES ($1,$2,$3,$4)',
        [id, x.date, x.closed ? null : x.start, x.closed ? null : x.end]);
    await appendAudit(c, { resourceId: id, actorId: actor.id, action: 'availability.set', entity: 'resource', entityId: id,
      payload: { rules: rules.length, exceptions: exceptions.length } });
    return { rules: rules.length, exceptions: exceptions.length };
  });
}

// Local dates are plain `date`s, converted with an explicit `AT TIME ZONE <resource tz>`; nothing steps a
// timestamptz by days and nothing depends on the session TimeZone. A window is the REAL interval between its two
// converted ends, sliced into back-to-back slots of `duration`:
//  - a start time that does not exist (spring-forward gap) moves to the first instant after the gap;
//  - a start or end time that happens twice (fall-back) is read as the later, standard-time occurrence (Postgres default,
//    asserted in test/availability.test.js).
// A slot is offered only if [start, start + duration + buffer) is free, which is exactly what the exclusion constraint checks.
export const SLOTS_SQL = `
WITH r AS (SELECT tz, buffer_minutes FROM resource WHERE id = $1),
days AS (SELECT ($2::date + i) AS day FROM generate_series(0, $3::date - $2::date) AS i),
win AS (
  SELECT (d.day + w.s) AT TIME ZONE r.tz AS ws, (d.day + w.e) AT TIME ZONE r.tz AS we
  FROM r, days d
  CROSS JOIN LATERAL (
    SELECT x.start_local AS s, x.end_local AS e FROM availability_exception x
      WHERE x.resource_id = $1 AND x.day = d.day AND x.start_local IS NOT NULL
    UNION ALL
    SELECT a.start_local, a.end_local FROM availability_rule a
      WHERE a.resource_id = $1 AND a.weekday = extract(isodow FROM d.day)
        AND NOT EXISTS (SELECT 1 FROM availability_exception x WHERE x.resource_id = $1 AND x.day = d.day)
  ) w
),
slots AS (
  SELECT s AS starts_at, s + make_interval(mins => $4) AS ends_at
  FROM win, LATERAL generate_series(ws, we - make_interval(mins => $4), make_interval(mins => $4)) AS s
)
SELECT slots.starts_at, slots.ends_at FROM slots, r
WHERE slots.starts_at >= now()
  AND NOT EXISTS (
  SELECT 1 FROM booking b
  WHERE b.resource_id = $1
    AND b.status IN ('held', 'confirmed')
    AND (b.status = 'confirmed' OR b.hold_expires_at > now())
    AND b.blocked && tstzrange(slots.starts_at, slots.ends_at + make_interval(mins => r.buffer_minutes), '[)'))
ORDER BY slots.starts_at`;

export async function availableSlots({ resourceId, from, to, durationMinutes, serviceId }, db = getPool()) {
  const id = rid(resourceId);
  from = day(from, 'from'); to = day(to, 'to');
  const span = (Date.parse(to) - Date.parse(from)) / 86_400_000;
  if (span < 0 || span > 400) throw new AppError(422, 'invalid', 'from..to must be 0 to 400 days');
  let mins = durationMinutes != null ? Number(durationMinutes) : null;
  if (serviceId != null) {
    const { rows: [s] } = await db.query('SELECT duration_minutes FROM service WHERE id = $1 AND resource_id = $2', [rid(serviceId), id]);
    if (!s) throw new AppError(404, 'not_found');
    mins = s.duration_minutes;
  }
  if (!Number.isInteger(mins) || mins < 1 || mins > 1440) throw new AppError(422, 'invalid', 'durationMinutes or serviceId required');
  const { rows: [r] } = await db.query('SELECT 1 FROM resource WHERE id = $1', [id]);
  if (!r) throw new AppError(404, 'not_found');
  const { rows } = await db.query(SLOTS_SQL, [id, from, to, mins]);
  return rows.map((x) => ({ startsAt: x.starts_at.toISOString(), endsAt: x.ends_at.toISOString() }));
}

export async function listServices(resourceId) {
  const { rows } = await getPool().query('SELECT * FROM service WHERE resource_id = $1 ORDER BY id', [rid(resourceId)]);
  return rows.map((s) => ({ id: s.id, resourceId: s.resource_id, name: s.name, durationMinutes: s.duration_minutes }));
}

export async function getAvailability(resourceId) {
  const id = rid(resourceId), db = getPool();
  const { rows: rules } = await db.query(
    `SELECT weekday, to_char(start_local, 'HH24:MI') AS start, to_char(end_local, 'HH24:MI') AS "end" FROM availability_rule WHERE resource_id = $1 ORDER BY weekday, start_local`, [id]);
  const { rows: ex } = await db.query(
    `SELECT to_char(day, 'YYYY-MM-DD') AS date, to_char(start_local, 'HH24:MI') AS start, to_char(end_local, 'HH24:MI') AS "end" FROM availability_exception WHERE resource_id = $1 ORDER BY day, start_local`, [id]);
  return { rules, exceptions: ex.map((x) => (x.start ? x : { date: x.date, closed: true })) };
}
