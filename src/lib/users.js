import { hash, verify } from '@node-rs/argon2';
import { AppError, getPool, withResourceLock } from './db.js';
import { appendAudit } from './audit.js';

const ROLES = ['admin', 'staff', 'viewer'];
const EMAIL = /^[^\s@]{1,64}@[^\s@]{1,190}\.[^\s@]{2,}$/;
const SYSTEM = 0; // advisory lock key for the system audit chain (resource ids start at 1)
const uid = (v) => { if (!/^\d+$/.test(String(v))) throw new AppError(404, 'not_found'); return String(v); };
const strong = (pw, email) => {
  if (typeof pw !== 'string' || pw.length < 12 || pw.length > 200) throw new AppError(422, 'invalid', 'password must be 12 to 200 characters');
  const name = String(email ?? '').split('@')[0].toLowerCase();
  if (name.length > 3 && pw.toLowerCase().includes(name)) throw new AppError(422, 'invalid', 'password must not contain the email name');
};
const pub = (u) => ({ id: u.id, email: u.email, role: u.role, disabled: !!u.disabled_at, locked: !!(u.locked_until && u.locked_until > new Date()), createdAt: u.created_at.toISOString() });
const sys = (c, actor, action, userId, payload = {}) => appendAudit(c, { resourceId: null, actorId: actor.id, action, entity: 'user', entityId: userId, payload });

export async function listUsers() {
  const { rows } = await getPool().query('SELECT * FROM app_user ORDER BY id');
  return rows.map(pub);
}

export async function createUser(b, actor) {
  const email = String(b.email ?? '').trim().toLowerCase();
  if (!EMAIL.test(email)) throw new AppError(422, 'invalid', 'a valid email is required');
  if (!ROLES.includes(b.role)) throw new AppError(422, 'invalid', 'role must be admin, staff or viewer');
  strong(b.password, email);
  const h = await hash(b.password);
  return withResourceLock(SYSTEM, async (c) => {
    const { rows: [u] } = await c.query('INSERT INTO app_user (email, password_hash, role) VALUES ($1,$2,$3) RETURNING *', [email, h, b.role]);
    await sys(c, actor, 'user.create', u.id, { role: b.role }); // no email in the audit trail
    return pub(u);
  });
}

// Role, enabled state and password reset. Admins cannot change their own role or disable themselves (use the password form for yourself).
export async function updateUser(userId, b, actor) {
  const id = uid(userId);
  if (b.role !== undefined && !ROLES.includes(b.role)) throw new AppError(422, 'invalid', 'role must be admin, staff or viewer');
  if (b.disabled !== undefined && typeof b.disabled !== 'boolean') throw new AppError(422, 'invalid', 'disabled must be true or false');
  if (id === String(actor.id) && (b.role !== undefined || b.disabled !== undefined || b.password !== undefined))
    throw new AppError(409, 'self_change', 'you cannot change your own role or status here, or reset your own password; use the password form');
  let h = null;
  if (b.password !== undefined) { strong(b.password); h = await hash(b.password); }
  return withResourceLock(SYSTEM, async (c) => {
    const { rows: [old] } = await c.query('SELECT * FROM app_user WHERE id = $1 FOR UPDATE', [id]);
    if (!old) throw new AppError(404, 'not_found');
    let u = old;
    if (b.role !== undefined && b.role !== old.role) {
      ({ rows: [u] } = await c.query('UPDATE app_user SET role = $2 WHERE id = $1 RETURNING *', [id, b.role]));
      await sys(c, actor, 'user.role_change', id, { from: old.role, to: b.role });
    }
    if (b.disabled !== undefined && b.disabled !== !!old.disabled_at) {
      ({ rows: [u] } = await c.query('UPDATE app_user SET disabled_at = CASE WHEN $2 THEN now() END, failed_logins = 0, locked_until = NULL WHERE id = $1 RETURNING *', [id, b.disabled]));
      if (b.disabled) await c.query('DELETE FROM session WHERE user_id = $1', [id]);
      await sys(c, actor, b.disabled ? 'user.disable' : 'user.enable', id);
    }
    if (h) {
      ({ rows: [u] } = await c.query('UPDATE app_user SET password_hash = $2, failed_logins = 0, locked_until = NULL WHERE id = $1 RETURNING *', [id, h]));
      await c.query('DELETE FROM session WHERE user_id = $1', [id]); // sessions made with the old password end
      await sys(c, actor, 'user.password_reset', id);
    }
    return pub(u);
  });
}

// Own password. The user's other sessions end; the current one stays.
export async function changeOwnPassword(user, currentTokenHash, b) {
  strong(b.next, user.email);
  const { rows: [u] } = await getPool().query('SELECT password_hash FROM app_user WHERE id = $1', [user.id]);
  if (!u || !(await verify(u.password_hash, String(b.current ?? '')).catch(() => false))) throw new AppError(401, 'bad_credentials', 'current password is wrong');
  const h = await hash(b.next);
  return withResourceLock(SYSTEM, async (c) => {
    await c.query('UPDATE app_user SET password_hash = $2 WHERE id = $1', [user.id, h]);
    await c.query('DELETE FROM session WHERE user_id = $1 AND token_hash <> $2', [user.id, currentTokenHash]);
    await sys(c, user, 'user.password_change', user.id);
    return { ok: true };
  });
}
