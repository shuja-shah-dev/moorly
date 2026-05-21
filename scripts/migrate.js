// Applies prisma/migrations/*/migration.sql in order, once each, and records them in schema_migration.
// Uses the owner connection (ADMIN_DATABASE_URL). The app itself never has DDL rights.
import { readdir, readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import pg from 'pg';

const DIR = new URL('../prisma/migrations/', import.meta.url);

export async function applyMigrations(c) {
  await c.query('CREATE TABLE IF NOT EXISTS schema_migration (name text PRIMARY KEY, applied_at timestamptz NOT NULL DEFAULT now())');
  const done = new Set((await c.query('SELECT name FROM schema_migration')).rows.map((r) => r.name));
  const applied = [];
  for (const name of (await readdir(DIR)).filter((d) => /^\d{4}_/.test(d)).sort()) {
    if (done.has(name)) continue;
    await c.query('BEGIN');
    try {
      await c.query(await readFile(new URL(`${name}/migration.sql`, DIR), 'utf8'));
      await c.query('INSERT INTO schema_migration (name) VALUES ($1)', [name]);
      await c.query('COMMIT');
    } catch (e) { await c.query('ROLLBACK'); throw new Error(`migration ${name} failed: ${e.message}`); }
    applied.push(name);
  }
  return applied;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  if (!process.env.ADMIN_DATABASE_URL) { console.error('ADMIN_DATABASE_URL is not set (see .env.example)'); process.exit(1); }
  const c = new pg.Client(process.env.ADMIN_DATABASE_URL);
  await c.connect();
  const applied = await applyMigrations(c);
  console.log(applied.length ? `applied: ${applied.join(', ')}` : 'database is up to date');
  await c.end();
}
