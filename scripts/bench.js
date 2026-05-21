// node --env-file=.env scripts/bench.js db            storage per row + p95 of the 12-month availability query
// BASE_URL=http://127.0.0.1:3000 node --env-file=.env scripts/bench.js http    HTTP load against `next build && next start`
// Raw numbers go to bench/results.json, EXPLAIN output to bench/explain-availability.txt, a summary to bench/results.md.
import os from 'node:os';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import pg from 'pg';
import { SLOTS_SQL } from '../src/lib/availability.js';

const OUT = new URL('../bench/', import.meta.url);
await mkdir(OUT, { recursive: true });
const load = async () => JSON.parse(await readFile(new URL('results.json', OUT), 'utf8').catch(() => '{}'));
const pct = (xs, p) => { const s = [...xs].sort((a, b) => a - b); return s[Math.min(s.length - 1, Math.ceil((p / 100) * s.length) - 1)]; };
const stats = (xs) => ({ n: xs.length, p50: pct(xs, 50), p95: pct(xs, 95), p99: pct(xs, 99), max: Math.max(...xs) });
const ms = (x) => `${x.toFixed(1)} ms`;
const mode = process.argv[2];
const results = await load();
results.env = { cores: os.cpus().length, cpu: os.cpus()[0].model.trim(), ramGB: +(os.totalmem() / 2 ** 30).toFixed(1), node: process.version,
  dbMemLimit: '384m (docker-compose.yml)', dbPoolSize: Number(process.env.DB_POOL_MAX ?? 10) };

if (mode === 'db') {
  const c = new pg.Client(process.env.ADMIN_DATABASE_URL); await c.connect();
  await c.query('VACUUM ANALYZE booking');
  const { rows: [z] } = await c.query(`SELECT count(*)::int AS n, pg_total_relation_size('booking') AS total, pg_relation_size('booking') AS heap, pg_indexes_size('booking') AS idx FROM booking`);
  const { rows: [v] } = await c.query('SHOW server_version');
  const { rows: rs } = await c.query(`SELECT id FROM resource WHERE name LIKE 'Synthetic resource %'`);
  if (!rs.length) throw new Error('no synthetic data: run `npm run db:seed` first');
  await c.end();
  const db = new pg.Client(process.env.DATABASE_URL); await db.connect(); // the app role, like production
  const q = (id) => db.query(SLOTS_SQL, [id, '2027-01-01', '2027-12-31', 30]);
  for (let i = 0; i < 5; i++) await q(rs[i % rs.length].id); // warm-up, not counted
  const K = Number(process.env.BENCH_K ?? 300), times = []; let slots = 0;
  for (let i = 0; i < K; i++) {
    const id = rs[Math.floor(Math.random() * rs.length)].id, t = performance.now();
    const r = await q(id); times.push(performance.now() - t); slots += r.rowCount;
  }
  const plan = (await db.query(`EXPLAIN (ANALYZE, BUFFERS) ${SLOTS_SQL}`, [rs[0].id, '2027-01-01', '2027-12-31', 30])).rows.map((r) => r['QUERY PLAN']).join('\n');
  await writeFile(new URL('explain-availability.txt', OUT), `PostgreSQL ${v.server_version}, ${z.n} bookings, 12-month window, 30 min service\n\n${plan}\n`);
  await db.end();
  results.db = { postgres: v.server_version, bookings: z.n, bytesPerRowTotal: Math.round(z.total / z.n), bytesPerRowHeap: Math.round(z.heap / z.n),
    bytesPerRowIndexes: Math.round(z.idx / z.n), totalMB: +(z.total / 2 ** 20).toFixed(1), avgSlotsReturned: Math.round(slots / K),
    availability12m: { ...stats(times), K, rawMs: times.map((t) => +t.toFixed(2)) }, usesExclusionIndex: /booking_no_overlap/.test(plan), seqScanOnBooking: /Seq Scan on booking/.test(plan) };
  console.log(JSON.stringify({ ...results.db, availability12m: { ...results.db.availability12m, rawMs: undefined } }, null, 1));
}

if (mode === 'http') {
  const base = process.env.BASE_URL ?? 'http://127.0.0.1:3000';
  const post = (path, token, body) => fetch(base + path, { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` }, body: JSON.stringify(body) });
  const login = await fetch(base + '/api/auth/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email: process.env.FIRST_ADMIN_EMAIL, password: process.env.FIRST_ADMIN_PASSWORD }) });
  const token = (await login.json()).token;
  if (!token) throw new Error('login failed');
  const mk = async (name) => (await (await post('/api/resources', token, { name, tz: 'Europe/Berlin', bufferMinutes: 0 })).json()).id;
  const out = {};

  // 1. Same slot, N at once, through HTTP.
  const N = Number(process.env.RACE_N ?? 200), rid = await mk(`bench race ${Date.now()}`);
  const t0 = performance.now();
  const race = await Promise.all(Array.from({ length: N }, () => post('/api/bookings', token, { resourceId: rid, startsAt: '2027-02-01T09:00:00Z', endsAt: '2027-02-01T10:00:00Z', status: 'confirmed' }).then((r) => r.status)));
  const tally = {}; for (const s of race) tally[s] = (tally[s] ?? 0) + 1;
  out.race = { httpRequests: N, status: tally, wallMs: Math.round(performance.now() - t0) };

  // 2. Closed-loop load for D seconds with W workers: reads and writes.
  const W = Number(process.env.BENCH_WORKERS ?? 8), D = Number(process.env.BENCH_SECONDS ?? 15);
  const syn = (await (await fetch(base + '/api/resources', { headers: { authorization: `Bearer ${token}` } })).json()).filter((r) => r.name.startsWith('Synthetic'));
  const writers = await Promise.all(Array.from({ length: 20 }, (_, i) => mk(`bench write ${Date.now()} ${i}`)));
  const run = async (name, fn) => {
    const lat = [], codes = {}; let k = 0; const end = performance.now() + D * 1000, start = performance.now();
    await Promise.all(Array.from({ length: W }, async (_, w) => { while (performance.now() < end) {
      const t = performance.now(); const s = await fn(w, k++); lat.push(performance.now() - t); codes[s] = (codes[s] ?? 0) + 1; } }));
    out[name] = { workers: W, seconds: D, requests: lat.length, reqPerSec: +(lat.length / ((performance.now() - start) / 1000)).toFixed(1), status: codes, ...stats(lat) };
  };
  if (syn.length) await run('availability12m', async () => {
    const id = syn[Math.floor(Math.random() * syn.length)].id;
    return (await fetch(`${base}/api/availability?resourceId=${id}&from=2027-01-01&to=2027-12-31&durationMinutes=30`, { headers: { authorization: `Bearer ${token}` } }).then(async (r) => { await r.arrayBuffer(); return r.status; }));
  });
  await run('bookingWrites', async (w, k) => { // distinct, non-overlapping slots spread over 20 resources
    const s = new Date(Date.UTC(2028, 0, 1) + k * 3_600_000 * 2);
    return (await post('/api/bookings', token, { resourceId: writers[k % writers.length], startsAt: s.toISOString(), endsAt: new Date(+s + 1_800_000).toISOString(), status: 'confirmed' })).status;
  });
  results.http = { baseUrl: base, ...out, note: 'load generator and server share the same 2 cores' };
  console.log(JSON.stringify(results.http, null, 1));
}

await writeFile(new URL('results.json', OUT), JSON.stringify(results, null, 1));
const e = results.env, d = results.db, h = results.http;
const md = [`# Benchmark results`, ``,
  `Measured on: ${e.cpu}, ${e.cores} logical cores, ${e.ramGB} GB RAM, Node ${e.node}. Postgres runs in Docker with \`mem_limit\` ${e.dbMemLimit}. App DB pool size: ${e.dbPoolSize}.`,
  `The load generator and the server share these same cores, so the HTTP numbers are what this machine does with both running, not what the server alone can do.`, ``];
if (d) md.push(`## Storage and availability query (PostgreSQL ${d.postgres})`, ``,
  `| Measure | Value |`, `|---|---|`, `| bookings in table | ${d.bookings} |`,
  `| bytes per row, heap + indexes | ${d.bytesPerRowTotal} (heap ${d.bytesPerRowHeap}, indexes ${d.bytesPerRowIndexes}) |`,
  `| table total | ${d.totalMB} MB |`,
  `| projection to 1,000,000 rows (linear, from the row above) | ${Math.round(d.bytesPerRowTotal * 1e6 / 2 ** 20)} MB |`,
  `| 12-month availability query, p50 / p95 / p99 / max | ${ms(d.availability12m.p50)} / ${ms(d.availability12m.p95)} / ${ms(d.availability12m.p99)} / ${ms(d.availability12m.max)} (K = ${d.availability12m.K} random resources) |`,
  `| slots returned per query (avg) | ${d.avgSlotsReturned} |`,
  `| plan uses \`booking_no_overlap\` | ${d.usesExclusionIndex ? 'yes' : 'NO'}; sequential scan on booking: ${d.seqScanOnBooking ? 'YES' : 'no'} |`, ``,
  `Full plan: [explain-availability.txt](explain-availability.txt). Raw timings: \`results.json\`.`, ``);
if (h) md.push(`## HTTP (\`next build && next start\`)`, ``,
  `- Same-slot race: ${h.race.httpRequests} concurrent HTTP requests, DB pool ${e.dbPoolSize}: ${JSON.stringify(h.race.status)} in ${h.race.wallMs} ms.`,
  ...['availability12m', 'bookingWrites'].filter((k) => h[k]).map((k) => `- ${k}: ${h[k].workers} workers, ${h[k].seconds} s, ${h[k].requests} requests, ${h[k].reqPerSec} req/s, p50 ${ms(h[k].p50)}, p95 ${ms(h[k].p95)}, p99 ${ms(h[k].p99)}, status ${JSON.stringify(h[k].status)}`), ``);
await writeFile(new URL('results.md', OUT), md.join('\n'));
