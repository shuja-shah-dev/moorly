import pg from 'pg';
import { env } from './env.js';

let pool;
export const getPool = () => (pool ??= new pg.Pool({ connectionString: env().databaseUrl, max: env().poolMax }));

export class AppError extends Error {
  constructor(status, code, message = code) { super(message); this.status = status; this.code = code; }
}

// One transaction holding the per-resource advisory lock. Booking writes and the audit chain both run inside it.
export async function withResourceLock(resourceId, fn) {
  const c = await getPool().connect();
  try {
    await c.query('BEGIN');
    await c.query('SELECT pg_advisory_xact_lock($1)', [resourceId]);
    const out = await fn(c);
    await c.query('COMMIT');
    return out;
  } catch (e) {
    await c.query('ROLLBACK').catch(() => {});
    if (e.code === '23P01') throw new AppError(409, 'slot_taken', 'that time is already booked');
    if (e.code === '23514' && /active admin/.test(e.message)) throw new AppError(409, 'last_admin', 'at least one active admin must remain');
    if (e.code === '23505') throw new AppError(409, 'duplicate', 'duplicate key');
    throw e;
  } finally {
    c.release();
  }
}
