import { createHash, randomBytes } from 'node:crypto';
import { hash, verify } from '@node-rs/argon2';
import { AppError, getPool, withResourceLock } from './db.js';
import { appendAudit } from './audit.js';

const MAX_FAILS = 5, LOCK_MIN = 15, SESSION_HOURS = 8;
export const sha256 = (s) => createHash('sha256').update(s).digest('hex');
export const hashPassword = (pw) => hash(pw); // argon2id is the default

// Unknown email still pays for one hash check, so response time does not reveal which emails exist.
const dummy = hash('not-a-real-password');

const sysAudit = (userId, action) => withResourceLock(0, (c) => appendAudit(c, { resourceId: null, actorId: userId, action, entity: 'user', entityId: userId }));

export async function login(email, password) {
  const db = getPool();
  const { rows: [u] } = await db.query('SELECT * FROM app_user WHERE email = $1', [email]);
  if (!u || u.disabled_at) { await verify(await dummy, String(password)).catch(() => {}); throw new AppError(401, 'bad_credentials'); }
  if (u.locked_until && u.locked_until > new Date()) throw new AppError(423, 'locked', 'account locked, try later');
  if (u.locked_until) { // lock has run out: start counting from zero again
    await db.query('UPDATE app_user SET failed_logins = 0, locked_until = NULL WHERE id = $1', [u.id]);
    u.failed_logins = 0;
  }
  if (!(await verify(u.password_hash, String(password)).catch(() => false))) {
    const { rows: [after] } = await db.query(
      `UPDATE app_user SET failed_logins = failed_logins + 1,
         locked_until = CASE WHEN failed_logins + 1 >= $2 THEN now() + make_interval(mins => $3) ELSE locked_until END
       WHERE id = $1 RETURNING failed_logins`, [u.id, MAX_FAILS, LOCK_MIN]);
    if (after.failed_logins === MAX_FAILS) await sysAudit(u.id, 'user.lockout');
    throw new AppError(401, 'bad_credentials');
  }
  await db.query('UPDATE app_user SET failed_logins = 0, locked_until = NULL WHERE id = $1', [u.id]);
  const token = randomBytes(32).toString('base64url');
  await db.query(
    `INSERT INTO session (token_hash, user_id, expires_at) VALUES ($1, $2, now() + make_interval(hours => $3))`,
    [sha256(token), u.id, SESSION_HOURS]);
  await sysAudit(u.id, 'user.login');
  return { token, maxAge: SESSION_HOURS * 3600, user: { id: u.id, email: u.email, role: u.role } };
}

export const tokenOf = (req) => /^Bearer (\S+)$/.exec(req.headers.get('authorization') ?? '')?.[1]
  ?? /(?:^|;\s*)moorly_session=([\w-]+)/.exec(req.headers.get('cookie') ?? '')?.[1];

export async function logout(req) {
  const token = tokenOf(req);
  if (token) await getPool().query('DELETE FROM session WHERE token_hash = $1', [sha256(token)]);
}

export async function authenticate(req) {
  const token = tokenOf(req);
  if (!token) return null;
  const { rows: [u] } = await getPool().query(
    `SELECT u.id, u.email, u.role FROM session s JOIN app_user u ON u.id = s.user_id
     WHERE s.token_hash = $1 AND s.expires_at > now() AND u.disabled_at IS NULL`, [sha256(token)]);
  return u ?? null;
}
