import { AppError, getPool, withResourceLock } from './db.js';
import { appendAudit } from './audit.js';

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
  startsAt: r.starts_at.toISOString(), endsAt: r.ends_at.toISOString(), blockedUntil: r.blocked_until.toISOString() });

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
  const { rows } = await getPool().query('SELECT id, name, tz, buffer_minutes FROM resource ORDER BY id');
  return rows.map((r) => ({ id: r.id, name: r.name, tz: r.tz, bufferMinutes: r.buffer_minutes }));
}

export async function listBookings(resourceId) {
  const { rows } = await getPool().query(
    `SELECT ${SEL} FROM booking WHERE resource_id = $1 ORDER BY starts_at`, [id(resourceId)]);
  return rows.map(pub);
}

export async function createBooking(b, actor) {
  const rid = id(b.resourceId), { startsAt, endsAt } = span(b);
  const status = b.status ?? 'held', kind = b.kind ?? 'booking';
  if (!['held', 'confirmed'].includes(status) || !['booking', 'block'].includes(kind))
    throw new AppError(422, 'invalid', 'status must be held|confirmed, kind booking|block');
  if (b.idempotencyKey != null && (typeof b.idempotencyKey !== 'string' || !b.idempotencyKey))
    throw new AppError(422, 'invalid', 'idempotencyKey must be a non-empty string');
  return withResourceLock(rid, async (c) => {
    if (b.idempotencyKey) {
      const { rows: [old] } = await c.query(`SELECT ${SEL} FROM booking WHERE idempotency_key = $1`, [b.idempotencyKey]);
      if (old) {
        if (old.resource_id !== rid || old.starts_at.toISOString() !== startsAt || old.ends_at.toISOString() !== endsAt)
          throw new AppError(409, 'idempotency_key_reused', 'that key was used for a different booking');
        return { ...pub(old), replayed: true };
      }
    }
    const { rows: [r] } = await c.query(
      `INSERT INTO booking (resource_id, kind, status, starts_at, ends_at, idempotency_key)
       VALUES ($1,$2,$3,$4,$5,$6) RETURNING ${SEL}`,
      [rid, kind, status, startsAt, endsAt, b.idempotencyKey ?? null]);
    await appendAudit(c, { resourceId: rid, actorId: actor.id, action: 'booking.create', entity: 'booking',
      entityId: r.id, payload: { kind, status, startsAt, endsAt } });
    return pub(r);
  });
}

async function change(bookingId, actor, action, set, args, from) {
  const bid = id(bookingId);
  const { rows: [b] } = await getPool().query('SELECT resource_id FROM booking WHERE id = $1', [bid]);
  if (!b) throw new AppError(404, 'not_found');
  return withResourceLock(b.resource_id, async (c) => {
    const { rows: [r] } = await c.query(
      `UPDATE booking SET ${set} WHERE id = $1 AND status = ANY($2) RETURNING ${SEL}`, [bid, from, ...args]);
    if (!r) throw new AppError(409, 'bad_state', `booking is not ${from.join(' or ')}`);
    await appendAudit(c, { resourceId: b.resource_id, actorId: actor.id, action, entity: 'booking', entityId: bid,
      payload: { status: r.status, startsAt: r.starts_at.toISOString(), endsAt: r.ends_at.toISOString() } });
    return pub(r);
  });
}

export const cancelBooking = (bid, actor) =>
  change(bid, actor, 'booking.cancel', `status = 'cancelled'`, [], ['held', 'confirmed']);
export const confirmBooking = (bid, actor) =>
  change(bid, actor, 'booking.confirm', `status = 'confirmed'`, [], ['held']);
// One UPDATE in one transaction: if the new time is taken (23P01) nothing changes and the old slot is kept.
export const rescheduleBooking = (bid, b, actor) => {
  const { startsAt, endsAt } = span(b);
  return change(bid, actor, 'booking.reschedule', 'starts_at = $3, ends_at = $4', [startsAt, endsAt], ['held', 'confirmed']);
};
