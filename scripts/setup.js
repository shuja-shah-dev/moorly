// Gives the least-privilege app role its password and creates the first admin. Safe to run again.
import pg from 'pg';
import { hash } from '@node-rs/argon2';

const need = (k) => {
  const v = process.env[k];
  if (!v || /change-me/i.test(v)) { console.error(`${k} must be set to a real value (see .env.example)`); process.exit(1); }
  return v;
};
const [url, appPw, email, pw] = ['ADMIN_DATABASE_URL', 'APP_DB_PASSWORD', 'FIRST_ADMIN_EMAIL', 'FIRST_ADMIN_PASSWORD'].map(need);
if (pw.length < 12) { console.error('FIRST_ADMIN_PASSWORD must be at least 12 characters'); process.exit(1); }

const c = new pg.Client(url);
await c.connect();
await c.query(`ALTER ROLE moorly_app LOGIN PASSWORD ${(await c.query('SELECT quote_literal($1) AS q', [appPw])).rows[0].q}`);
const { rowCount } = await c.query(
  `INSERT INTO app_user (email, password_hash, role) VALUES ($1, $2, 'admin') ON CONFLICT (email) DO NOTHING`, [email, await hash(pw)]);
console.log(`app role ready; admin ${email} ${rowCount ? 'created' : 'already exists (password left unchanged)'}`);
await c.end();
