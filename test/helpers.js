import pg from 'pg';
import { hash } from '@node-rs/argon2';
import { applyMigrations } from '../scripts/migrate.js';

const ADMIN_URL = process.env.ADMIN_DATABASE_URL ?? 'postgres://moorly:moorly_dev_only@127.0.0.1:5433/moorly';
export const PASSWORD = 'correct horse battery';
const withDb = (url, db, user, pw) => { const u = new URL(url); u.pathname = '/' + db; if (user) { u.username = user; u.password = pw; } return u.href; };

// The app role is cluster-wide, so tests never touch its password: they log in as the owner and run the session AS moorly_app
// (same privileges, enforced by Postgres). Fresh database with every migration applied, an app-role login, and one user per role.
export async function makeDb(name) {
  const admin = new pg.Client(ADMIN_URL);
  await admin.connect();
  await admin.query(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`);
  await admin.query(`CREATE DATABASE ${name}`);
  await admin.end();
  const owner = new pg.Client(withDb(ADMIN_URL, name));
  await owner.connect();
  await applyMigrations(owner); // the same code path as `npm run db:migrate`
  const h = await hash(PASSWORD);
  for (const role of ['admin', 'staff', 'viewer'])
    await owner.query('INSERT INTO app_user (email, password_hash, role) VALUES ($1,$2,$3)', [`${role}@test.local`, h, role]);
  return { owner, ownerUrl: withDb(ADMIN_URL, name), appUrl: withDb(ADMIN_URL, name) + '?options=' + encodeURIComponent('-c role=moorly_app') };
}
