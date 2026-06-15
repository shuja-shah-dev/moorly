import { AppError, getPool, withResourceLock } from './db.js';
import { appendAudit } from './audit.js';
import { decryptField } from './crypto.js';

const HOLD_MIN = Number(process.env.HOLD_MINUTES ?? 10);
const SEL = '*, upper(blocked) AS blocked_until';
const id = (v) => { if (!/^\d+$/.test(String(v))) throw new AppError(404, 'not_found'); return String(v); };
const when = (v, name) => {
  const d = new Date(v);
  if (typeof v !== 'string' || Number.isNaN(d.getTime())) throw new AppError(422, 'invalid', `${name} must be an ISO date-time`);
  return d.toISOString();
};
const span = (b) => {
  const s = { startsAt: when(b.startsAt, 'startsAt'), endsAt: when(b.endsAt, 'endsAt') };
  if (new Date(s.endsAt) <= new Date(s.startsAt)) throw new AppError(422, 'invalid', 'endsAt must be after startsAt');
  return s;
};
const pub = (r) => ({ id: r.id, resourceId: r.resource_id, kind: r.kind, status: r.status,
  startsAt: r.starts_at.toISOString(), endsAt: r.ends_at.toISOString(), blockedUntil: r.blocked_until.toISOString(),
  holdExpiresAt: r.hold_expires_at ? r.hold_expires_at.toISOString() : null, serviceId: r.service_id ?? null, guest: !!r.guest_token_hash });

export async function createResource(b, actor) {
  const tz = String(b.tz ?? '');
  try { new Intl.DateTimeFormat('en', { timeZone: tz }); } catch { throw new AppError(422, 'invalid', 'tz must be an IANA zone'); }
  const buffer = b.bufferMinutes ?? 0;
  if (typeof b.name !== 'string' || !b.name.trim() || !Number.isInteger(buffer) || buffer < 0)
    throw new AppError(422, 'invalid', 'name and bufferMinutes (>= 0) required');
  const c = await getPool().connect();
  try {
    await c.query('BEGIN');
    const { rows: [r] } = await c.query(
      'INSERT INTO resource (name, tz, buffer_minutes) VALUES ($1,$2,$3) RETURNING *', [b.name.trim(), tz, buffer]);
    await c.query('SELECT pg_advisory_xact_lock($1)', [r.id]);
    await appendAudit(c, { resourceId: r.id, actorId: actor.id, action: 'resource.create', entity: 'resource', entityId: r.id });
    await c.query('COMMIT');
    return { id: r.id, name: r.name, tz: r.tz, bufferMinutes: r.buffer_minutes };
  } catch (e) { await c.query('ROLLBACK').catch(() => {}); throw e; } finally { c.release(); }
}

export async function listResources() {
  const { rows } = await getPool().query('SELECT id, name, tz, buffer_minutes, public_booking FROM resource ORDER BY id');
  return rows.map((r) => ({ id: r.id, name: r.name, tz: r.tz, bufferMinutes: r.buffer_minutes, publicBooking: r.public_booking }));
}

export async function setPublicBooking(resourceId, b, actor) {
  const rid = id(resourceId);
  if (typeof b.publicBooking !== 'boolean') throw new AppError(422, 'invalid', 'publicBooking must be true or false');
  return withResourceLock(rid, async (c) => {
    const { rows: [r] } = await c.query('UPDATE resource SET public_booking = $2 WHERE id = $1 RETURNING id, name, tz, buffer_minutes, public_booking', [rid, b.publicBooking]);
    if (!r) throw new AppError(404, 'not_found');
    await appendAudit(c, { resourceId: rid, actorId: actor.id, action: b.publicBooking ? 'resource.public_on' : 'resource.public_off', entity: 'resource', entityId: rid });
    return { id: r.id, name: r.name, tz: r.tz, bufferMinutes: r.buffer_minutes, publicBooking: r.public_booking };
  });
}

// Staff view of one booking, with the guest's details decrypted (only for bookings made through the public page).
export async function getBooking(bookingId) {
  const bid = id(bookingId);
  const { rows: [r] } = await getPool().query(`SELECT ${SEL}, guest_name_enc, guest_email_enc FROM booking WHERE id = $1`, [bid]);
  if (!r) throw new AppError(404, 'not_found');
  const out = pub(r);
  if (r.guest_name_enc) out.guestDetails = { name: decryptField(r.guest_name_enc, `booking:${r.id}:name`), email: decryptField(r.guest_email_enc, `booking:${r.id}:email`) };
  return out;
}

// Optional from/to (ISO) keep only bookings that overlap that window. The calendar asks for one day or one week at a time.
export async function listBookings(resourceId, { from, to } = {}) {
  const lo = from ? when(from, 'from') : null, hi = to ? when(to, 'to') : null;
  const { rows } = await getPool().query(
    `SELECT ${SEL} FROM booking WHERE resource_id = $1
       AND ($2::timestamptz IS NULL OR ends_at > $2) AND ($3::timestamptz IS NULL OR starts_at < $3) ORDER BY starts_at`,
    [id(resourceId), lo, hi]);
  return rows.map(pub);
}

// A hold that ran out is flipped to 'expired' (and audited) inside the lock, before any write that could collide with it.
// The availability query is read-only, so it hides stale holds with the same hold_expires_at test instead.
async function expireHolds(c, rid) {
  const { rows } = await c.query(
    `UPDATE booking SET status = 'expired' WHERE resource_id = $1 AND status = 'held' AND hold_expires_at <= now() RETURNING id, starts_at, ends_at`, [rid]);
  for (const r of rows)
    await appendAudit(c, { resourceId: rid, action: 'booking.expire', entity: 'booking', entityId: r.id,
      payload: { status: 'expired', startsAt: r.starts_at.toISOString(), endsAt: r.ends_at.toISOString() } });
}

// Either {startsAt, endsAt} (a slot) or {fromDate, toDate} (whole local days, inclusive): both become one tstzrange.
export async function createBooking(b, actor) {
  const rid = id(b.resourceId);
  const wholeDays = b.fromDate != null || b.toDate != null;
  let startsAt, endsAt;
  if (wholeDays) {
    for (const k of ['fromDate', 'toDate'])
      if (typeof b[k] !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(b[k]) || Number.isNaN(Date.parse(b[k] + 'T00:00:00Z')))
        throw new AppError(422, 'invalid', `${k} must be YYYY-MM-DD`);
    if (b.toDate < b.fromDate) throw new AppError(422, 'invalid', 'toDate must not be before fromDate');
  } else ({ startsAt, endsAt } = span(b));
  const status = b.status ?? 'held', kind = b.kind ?? 'booking';
  if (!['held', 'confirmed'].includes(status) || !['booking', 'block'].includes(kind))
    throw new AppError(422, 'invalid', 'status must be held|confirmed, kind booking|block');
  if (b.idempotencyKey != null && (typeof b.idempotencyKey !== 'string' || !b.idempotencyKey))
    throw new AppError(422, 'invalid', 'idempotencyKey must be a non-empty string');
  return withResourceLock(rid, async (c) => {
    await expireHolds(c, rid);
    if (wholeDays) { // local midnight to local midnight in the resource's own timezone, DST included
      const { rows: [t] } = await c.query(
        `SELECT ($1::date::timestamp AT TIME ZONE tz) AS s, (($2::date + 1)::timestamp AT TIME ZONE tz) AS e FROM resource WHERE id = $3`,
        [b.fromDate, b.toDate, rid]);
      if (!t) throw new AppError(404, 'not_found');
      startsAt = t.s.toISOString(); endsAt = t.e.toISOString();
    }
    if (b.idempotencyKey) {
      const { rows: [old] } = await c.query(`SELECT ${SEL} FROM booking WHERE idempotency_key = $1`, [b.idempotencyKey]);
      if (old) {
        if (old.resource_id !== rid || old.starts_at.toISOString() !== startsAt || old.ends_at.toISOString() !== endsAt)
          throw new AppError(409, 'idempotency_key_reused', 'that key was used for a different booking');
        return { ...pub(old), replayed: true };
      }
    }
    const { rows: [r] } = await c.query(
      `INSERT INTO booking (resource_id, kind, status, starts_at, ends_at, idempotency_key, hold_expires_at, service_id, guest_token_hash)
       VALUES ($1,$2,$3,$4,$5,$6, CASE WHEN $7::int IS NULL THEN NULL ELSE now() + make_interval(mins => $7::int) END, $8, $9)
       RETURNING ${SEL}`,
      [rid, kind, status, startsAt, endsAt, b.idempotencyKey ?? null, status === 'held' ? HOLD_MIN : null, b.serviceId ?? null, b.guestTokenHash ?? null]);
    await appendAudit(c, { resourceId: rid, actorId: actor.id ?? null, action: 'booking.create', entity: 'booking',
      entityId: r.id, payload: { kind, status, startsAt, endsAt, ...(b.guestTokenHash ? { source: 'public' } : {}) } });
    return pub(r);
  });
}

async function change(bookingId, actor, action, set, args, from, also = '') {
  const bid = id(bookingId);
  const { rows: [b] } = await getPool().query('SELECT resource_id FROM booking WHERE id = $1', [bid]);
  if (!b) throw new AppError(404, 'not_found');
  return withResourceLock(b.resource_id, async (c) => {
    await expireHolds(c, b.resource_id);
    const { rows: [r] } = await c.query(
      `UPDATE booking SET ${set} WHERE id = $1 AND status = ANY($2)${also} RETURNING ${SEL}`, [bid, from, ...args]);
    if (!r) throw new AppError(409, 'bad_state', `booking is not ${from.join(' or ')}`);
    await appendAudit(c, { resourceId: b.resource_id, actorId: actor.id, action, entity: 'booking', entityId: bid,
      payload: { status: r.status, startsAt: r.starts_at.toISOString(), endsAt: r.ends_at.toISOString() } });
    return pub(r);
  });
}

export { expireHolds };
export const cancelBooking = (bid, actor) =>
  change(bid, actor, 'booking.cancel', `status = 'cancelled'`, [], ['held', 'confirmed']);
export const confirmBooking = (bid, actor) =>
  change(bid, actor, 'booking.confirm', `status = 'confirmed'`, [], ['held']);
// Only after the start time: a future booking cannot be marked completed or no-show to free its slot early.
export const completeBooking = (bid, actor) =>
  change(bid, actor, 'booking.complete', `status = 'completed'`, [], ['confirmed'], ' AND starts_at <= now()');
export const noShowBooking = (bid, actor) =>
  change(bid, actor, 'booking.no_show', `status = 'no_show'`, [], ['confirmed'], ' AND starts_at <= now()');
// One UPDATE in one transaction: if the new time is taken (23P01) nothing changes and the old slot is kept.
export const rescheduleBooking = (bid, b, actor) => {
  const { startsAt, endsAt } = span(b);
  return change(bid, actor, 'booking.reschedule', 'starts_at = $3, ends_at = $4', [startsAt, endsAt], ['held', 'confirmed']);
};
