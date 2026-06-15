import { createHash, randomBytes } from 'node:crypto';
import { AppError, getPool, withResourceLock } from './db.js';
import { appendAudit } from './audit.js';
import { availableSlots } from './availability.js';
import { createBooking, expireHolds } from './booking.js';
import { encryptField } from './crypto.js';

const sha256 = (s) => createHash('sha256').update(s).digest('hex');
const rid = (v) => { if (!/^\d+$/.test(String(v))) throw new AppError(404, 'not_found'); return String(v); };
const TOKEN = /^[A-Za-z0-9_-]{20,80}$/;
const MAX_LIVE_HOLDS = 20; // per resource, so one client cannot park a whole calendar
const day = (ms) => new Date(ms).toISOString().slice(0, 10);

// Only resources an admin opened to the public are visible here; anything else is a plain 404.
async function open(resourceId) {
  const { rows: [r] } = await getPool().query('SELECT id, name, tz FROM resource WHERE id = $1 AND public_booking', [rid(resourceId)]);
  if (!r) throw new AppError(404, 'not_found');
  return r;
}

export async function publicResource(resourceId) {
  const r = await open(resourceId);
  const { rows } = await getPool().query('SELECT id, name, duration_minutes FROM service WHERE resource_id = $1 ORDER BY id', [r.id]);
  return { id: r.id, name: r.name, tz: r.tz, services: rows.map((s) => ({ id: s.id, name: s.name, durationMinutes: s.duration_minutes })) };
}

export async function publicSlots({ resourceId, serviceId, from, to }) {
  const r = await open(resourceId);
  if (!serviceId) throw new AppError(422, 'invalid', 'serviceId required');
  if ((Date.parse(to) - Date.parse(from)) / 86_400_000 > 62) throw new AppError(422, 'invalid', 'ask for at most 62 days');
  return availableSlots({ resourceId: r.id, serviceId, from, to });
}

// Step 1: reserve a slot for 10 minutes. The start time must be exactly one the availability query offers.
export async function createHold({ resourceId, serviceId, startsAt }) {
  const r = await open(resourceId);
  const t = Date.parse(startsAt);
  if (typeof startsAt !== 'string' || Number.isNaN(t)) throw new AppError(422, 'invalid', 'startsAt must be an ISO date-time');
  const slots = await availableSlots({ resourceId: r.id, serviceId, from: day(t - 86_400_000), to: day(t + 86_400_000) });
  const slot = slots.find((s) => s.startsAt === new Date(t).toISOString());
  if (!slot) throw new AppError(409, 'slot_taken', 'that time is not available');
  const { rows: [{ n }] } = await getPool().query(`SELECT count(*)::int AS n FROM booking WHERE resource_id = $1 AND status = 'held' AND hold_expires_at > now()`, [r.id]);
  if (n >= MAX_LIVE_HOLDS) throw new AppError(429, 'busy', 'too many bookings in progress, try again in a few minutes');
  const token = randomBytes(32).toString('base64url');
  const b = await createBooking({ resourceId: r.id, serviceId, startsAt: slot.startsAt, endsAt: slot.endsAt, status: 'held', guestTokenHash: sha256(token) }, { id: null });
  return { token, startsAt: b.startsAt, endsAt: b.endsAt, holdExpiresAt: b.holdExpiresAt };
}

async function byToken(token, c = getPool()) {
  if (!TOKEN.test(String(token))) throw new AppError(404, 'not_found');
  const { rows: [b] } = await c.query('SELECT * FROM booking WHERE guest_token_hash = $1', [sha256(token)]);
  if (!b) throw new AppError(404, 'not_found');
  return b;
}

const view = async (b) => {
  const { rows: [r] } = await getPool().query('SELECT name, tz FROM resource WHERE id = $1', [b.resource_id]);
  const { rows: [s] } = b.service_id ? await getPool().query('SELECT name FROM service WHERE id = $1', [b.service_id]) : { rows: [{}] };
  const expired = b.status === 'held' && b.hold_expires_at <= new Date();
  return { status: expired ? 'expired' : b.status, startsAt: b.starts_at.toISOString(), endsAt: b.ends_at.toISOString(), holdExpiresAt: b.hold_expires_at?.toISOString() ?? null,
    resource: { name: r.name, tz: r.tz }, service: s?.name ?? null };
};

// No personal details in this response, only what the guest chose.
export async function getGuestBooking(token) { return view(await byToken(token)); }

// Step 2: the guest gives a name and email; they are encrypted before they reach the table.
export async function confirmGuest(token, b) {
  const name = String(b.name ?? '').trim(), email = String(b.email ?? '').trim().toLowerCase();
  if (!name || name.length > 100) throw new AppError(422, 'invalid', 'name is required (up to 100 characters)');
  if (!/^[^\s@]{1,64}@[^\s@]{1,190}\.[^\s@]{2,}$/.test(email)) throw new AppError(422, 'invalid', 'a valid email is required');
  const row = await byToken(token);
  return withResourceLock(row.resource_id, async (c) => {
    await expireHolds(c, row.resource_id);
    const { rows: [u] } = await c.query(
      `UPDATE booking SET status = 'confirmed', guest_name_enc = $2, guest_email_enc = $3 WHERE id = $1 AND status = 'held' RETURNING *`,
      [row.id, encryptField(name, `booking:${row.id}:name`), encryptField(email, `booking:${row.id}:email`)]);
    if (!u) throw new AppError(409, 'hold_expired', 'this hold has run out; please pick a time again');
    await appendAudit(c, { resourceId: row.resource_id, action: 'booking.confirm', entity: 'booking', entityId: row.id, payload: { status: 'confirmed', source: 'public' } });
    return view(u);
  });
}

export async function cancelGuest(token) {
  const row = await byToken(token);
  return withResourceLock(row.resource_id, async (c) => {
    const { rows: [u] } = await c.query(`UPDATE booking SET status = 'cancelled' WHERE id = $1 AND status IN ('held','confirmed') AND starts_at > now() RETURNING *`, [row.id]);
    if (!u) throw new AppError(409, 'bad_state', 'this booking can no longer be cancelled here');
    await appendAudit(c, { resourceId: row.resource_id, action: 'booking.cancel', entity: 'booking', entityId: row.id, payload: { status: 'cancelled', source: 'guest' } });
    return view(u);
  });
}
