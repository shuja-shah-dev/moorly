import { AppError, getPool } from '../lib/db.js';
import { authenticate, login, logout, sha256, tokenOf } from '../lib/auth.js';
import * as us from '../lib/users.js';
import * as pb from '../lib/public.js';
import { verifyAudit } from '../lib/audit.js';
import * as bk from '../lib/booking.js';
import * as av from '../lib/availability.js';

// Deny by default: a route must be listed here to run. null = public, otherwise the roles allowed in.
export const POLICY = {
  'auth.login': null,
  'auth.me': ['admin', 'staff', 'viewer'],
  'auth.logout': ['admin', 'staff', 'viewer'],
  'services.list': ['admin', 'staff', 'viewer'],
  'availability.get': ['admin', 'staff', 'viewer'],
  'audit.list': ['admin'],
  'users.list': ['admin'],
  'users.create': ['admin'],
  'users.update': ['admin'],
  'auth.password': ['admin', 'staff', 'viewer'],
  'resources.update': ['admin'],
  'bookings.get': ['admin', 'staff'],
  'public.resource': null,
  'public.slots': null,
  'public.hold': null,
  'public.get': null,
  'public.confirm': null,
  'public.cancel': null,
  'resources.list': ['admin', 'staff', 'viewer'],
  'resources.create': ['admin'],
  'bookings.list': ['admin', 'staff', 'viewer'],
  'bookings.create': ['admin', 'staff'],
  'bookings.confirm': ['admin', 'staff'],
  'bookings.cancel': ['admin', 'staff'],
  'bookings.reschedule': ['admin', 'staff'],
  'bookings.complete': ['admin', 'staff'],
  'bookings.noShow': ['admin', 'staff'],
  'audit.verify': ['admin'],
  'services.create': ['admin'],
  'availability.set': ['admin'],
  'availability.slots': ['admin', 'staff', 'viewer'],
};

const json = (status, body, headers = {}) => Response.json(body, { status, headers });
const body = async (req) => { try { return (await req.json()) ?? {}; } catch { throw new AppError(400, 'bad_json'); } };

export function route(key, fn) {
  return async (req, ctx) => {
    try {
      if (!(key in POLICY)) throw new AppError(403, 'forbidden');
      let user = null;
      if (POLICY[key]) {
        user = await authenticate(req);
        if (!user) throw new AppError(401, 'unauthenticated');
        if (!POLICY[key].includes(user.role)) throw new AppError(403, 'forbidden');
      }
      return await fn(req, { user, params: (await ctx?.params) ?? {} });
    } catch (e) {
      if (e instanceof AppError) return json(e.status, { error: e.code, message: e.message });
      console.error('unhandled', e.code ?? e.name); // no request data in logs
      return json(500, { error: 'internal' });
    }
  };
}

// ponytail: in-memory, per process; use a shared store if the app runs on more than one instance.
// X-Forwarded-For is only believed when TRUST_PROXY=1 (a proxy you run sets it, so the last entry is its). Otherwise everyone shares
// one bucket per kind of request (login uses the email instead), so rotating the header cannot dodge a limit.
// Empty buckets are dropped and the map is capped.
const hits = new Map();
const rate = (bucket, key, max, windowMs) => {
  const k = `${bucket}|${key}`, now = Date.now(), recent = (hits.get(k) ?? []).filter((t) => now - t < windowMs);
  recent.push(now);
  hits.delete(k); hits.set(k, recent); // re-insert keeps the oldest keys first
  if (hits.size > 10_000) hits.delete(hits.keys().next().value);
  if (recent.length > max) throw new AppError(429, 'rate_limited');
};
const client = (req, fallback = 'direct') =>
  process.env.TRUST_PROXY === '1' ? req.headers.get('x-forwarded-for')?.split(',').pop().trim() || 'direct' : fallback;

export const H = {
  'auth.login': route('auth.login', async (req) => {
    const b = await body(req);
    rate('login', client(req, `email:${String(b.email).toLowerCase()}`), 10, 60_000);
    const s = await login(String(b.email ?? ''), b.password);
    const secure = process.env.NODE_ENV === 'production' ? '; Secure' : '';
    return json(200, { user: s.user, token: s.token }, {
      'Set-Cookie': `moorly_session=${s.token}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${s.maxAge}${secure}` });
  }),
  'resources.list': route('resources.list', async () => json(200, await bk.listResources())),
  'resources.create': route('resources.create', async (req, { user }) => json(201, await bk.createResource(await body(req), user))),
  'bookings.list': route('bookings.list', async (req) =>
    json(200, await bk.listBookings(...(({ resourceId, from, to }) => [resourceId, { from, to }])(Object.fromEntries(new URL(req.url).searchParams))))),
  'bookings.create': route('bookings.create', async (req, { user }) => {
    const b = await body(req);
    const r = await bk.createBooking({ ...b, idempotencyKey: req.headers.get('idempotency-key') ?? b.idempotencyKey }, user);
    return json(r.replayed ? 200 : 201, r);
  }),
  'bookings.confirm': route('bookings.confirm', async (_, { user, params }) => json(200, await bk.confirmBooking(params.id, user))),
  'bookings.cancel': route('bookings.cancel', async (_, { user, params }) => json(200, await bk.cancelBooking(params.id, user))),
  'bookings.complete': route('bookings.complete', async (_, { user, params }) => json(200, await bk.completeBooking(params.id, user))),
  'bookings.noShow': route('bookings.noShow', async (_, { user, params }) => json(200, await bk.noShowBooking(params.id, user))),
  'bookings.reschedule': route('bookings.reschedule', async (req, { user, params }) =>
    json(200, await bk.rescheduleBooking(params.id, await body(req), user))),
  'audit.verify': route('audit.verify', async (_, { params }) => {
    if (!/^(\d+|system)$/.test(params.id)) throw new AppError(404, 'not_found');
    return json(200, await verifyAudit(getPool(), params.id === 'system' ? null : params.id));
  }),
  'services.create': route('services.create', async (req, { params }) => json(201, await av.createService(params.id, await body(req)))),
  'availability.set': route('availability.set', async (req, { user, params }) => json(200, await av.setAvailability(params.id, await body(req), user))),
  'availability.slots': route('availability.slots', async (req) => {
    const q = Object.fromEntries(new URL(req.url).searchParams);
    return json(200, await av.availableSlots(q));
  }),
  'auth.me': route('auth.me', async (_, { user }) => json(200, user)),
  'auth.logout': route('auth.logout', async (req) => {
    await logout(req);
    return json(200, { ok: true }, { 'Set-Cookie': 'moorly_session=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0' });
  }),
  'services.list': route('services.list', async (req) => json(200, await av.listServices(new URL(req.url).searchParams.get('resourceId')))),
  'availability.get': route('availability.get', async (_, { params }) => json(200, await av.getAvailability(params.id))),
  'audit.list': route('audit.list', async (req, { params }) => {
    if (!/^(\d+|system)$/.test(params.id)) throw new AppError(404, 'not_found');
    const limit = Math.min(Math.max(Number(new URL(req.url).searchParams.get('limit')) || 100, 1), 500);
    const { rows } = await getPool().query(
      `SELECT seq, created_at, actor_id, action, entity, entity_id, payload, left(hash, 12) AS hash FROM audit_log WHERE resource_id IS NOT DISTINCT FROM $1 ORDER BY seq DESC LIMIT $2`, [params.id === 'system' ? null : params.id, limit]);
    return json(200, rows.map((r) => ({ seq: r.seq, at: r.created_at.toISOString(), actorId: r.actor_id, action: r.action, entity: r.entity, entityId: r.entity_id, payload: r.payload, hash: r.hash })));
  }),
  'users.list': route('users.list', async () => json(200, await us.listUsers())),
  'users.create': route('users.create', async (req, { user }) => json(201, await us.createUser(await body(req), user))),
  'users.update': route('users.update', async (req, { user, params }) => json(200, await us.updateUser(params.id, await body(req), user))),
  'auth.password': route('auth.password', async (req, { user }) => json(200, await us.changeOwnPassword(user, sha256(tokenOf(req)), await body(req)))),
  'resources.update': route('resources.update', async (req, { user, params }) => json(200, await bk.setPublicBooking(params.id, await body(req), user))),
  'bookings.get': route('bookings.get', async (_, { params }) => json(200, await bk.getBooking(params.id))),
  'public.resource': route('public.resource', async (req, { params }) => { rate('pub-read', client(req), 120, 60_000); return json(200, await pb.publicResource(params.id)); }),
  'public.slots': route('public.slots', async (req) => {
    rate('pub-read', client(req), 120, 60_000);
    return json(200, await pb.publicSlots(Object.fromEntries(new URL(req.url).searchParams)));
  }),
  'public.hold': route('public.hold', async (req) => { rate('pub-hold', client(req), 8, 600_000); return json(201, await pb.createHold(await body(req))); }),
  'public.get': route('public.get', async (req, { params }) => { rate('pub-read', client(req), 120, 60_000); return json(200, await pb.getGuestBooking(params.token)); }),
  'public.confirm': route('public.confirm', async (req, { params }) => { rate('pub-confirm', client(req), 20, 600_000); return json(200, await pb.confirmGuest(params.token, await body(req))); }),
  'public.cancel': route('public.cancel', async (req, { params }) => { rate('pub-confirm', client(req), 20, 600_000); return json(200, await pb.cancelGuest(params.token)); }),
};
