# Moorly

An open-source booking engine that cannot double-book. A business lists resources (chairs, rooms, people, units),
customers book a time, and **the database refuses overlapping bookings**, so concurrent requests cannot take the same slot.

MIT licence. Not a fork of anything and not affiliated with Cal.com or Cal.diy; see [docs/prior-art.md](docs/prior-art.md)
for the reference it was studied against and what it does differently.

## What is proven, and how to check it

| Claim | Check |
|---|---|
| 50 concurrent requests for one slot: the naive check-then-insert path double-books, the constrained path admits exactly 1 | `npm test` (`test/concurrency.test.js`, `test/api.test.js`) |
| The same through HTTP, 200 requests: 1 created, 199 conflicts | `npm run bench:http` |
| Every day of 2027 offers the right local slots in Berlin, New York, Sydney, Kolkata, and a zone that changes clocks at midnight | `test/availability.test.js` (transitions found with `Intl`, not hardcoded) |
| Deny-by-default access control, checked for every role on every endpoint | `test/api.test.js` |
| Tampering with, or deleting, an audit row is detected and the broken row named | `test/api.test.js` |
| Storage per row and 12-month availability p95 on 100,000 bookings | `npm run bench:db`, results in [bench/results.md](bench/results.md) |

The latest run is in [docs/evidence/](docs/evidence/). Measured on an i7-6500U (2 cores), 7.9 GB RAM, Postgres limited to 384 MB. Numbers and their limits are in `bench/results.md`.

## Run it

Needs Node 20.19+ and Docker.

```bash
git clone https://github.com/shuja-shah-dev/moorly.git && cd moorly
cp .env.example .env
```

Edit `.env`: replace every `change-me...` value. `FIELD_ENC_KEY` needs exactly 64 hex characters (`node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"`). `AUDIT_HMAC_KEY` needs 32+ random characters
(`node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"`). The same password must appear in
`POSTGRES_PASSWORD` and `ADMIN_DATABASE_URL`, and `APP_DB_PASSWORD` in `DATABASE_URL`. The app and `db:setup` refuse to start with the placeholders.

```bash
npm ci
docker compose up -d --wait db     # Postgres 16 on 127.0.0.1:5433
npm run db:migrate                 # applies prisma/migrations in order, once each
npm run db:setup                   # sets the app role password, creates the first admin from FIRST_ADMIN_*
npm test                           # 27 tests, run one file at a time; they create and drop their own moorly_test_* databases
npm run prove                      # same tests, writes docs/evidence/<date>/ (index.html, results.json, raw TAP)
npm run dev                        # http://localhost:3000 : sign in with FIRST_ADMIN_EMAIL / FIRST_ADMIN_PASSWORD
```

Optional: `npm run db:seed` (100 synthetic resources, 100,000 bookings), then `npm run bench:db`. For the HTTP benchmark use
`npm run build && npm start`, then `npm run bench:http` in another terminal (numbers from `npm run dev` mean nothing).
Browse the tables with `docker compose --profile tools up -d adminer` and open http://127.0.0.1:8081 (server `db`).

## How it works

- **Overlap is refused by Postgres**: `EXCLUDE USING gist (resource_id WITH =, blocked WITH &&) WHERE (status IN ('held','confirmed'))`.
  `blocked` is the booking plus the resource's turnaround buffer, set by a trigger on every insert and update. A request that loses
  gets SQLSTATE `23P01`, returned as `409`, never retried. Prisma cannot express this constraint, so schema changes are raw SQL migrations.
- **Time**: all instants are `timestamptz`; each resource has an IANA timezone. Weekly rules and exceptions are wall-clock times
  expanded at query time with an explicit `AT TIME ZONE`, so DST comes from the timezone database. A start time inside a
  spring-forward gap moves to the first instant after it; a repeated start time resolves to the later occurrence (asserted in a test).
  Postgres and Node ship separate timezone databases and can disagree about a zone; keep both current.
- **Holds** expire (`hold_expires_at`, default 10 minutes). The availability query hides stale holds; the next write flips them to `expired` and audits it.
- **Date-range bookings** (`fromDate`/`toDate`, whole local days) and slot bookings use the same table and the same constraint.
- **Audit log**: one HMAC-SHA256 hash chain per resource, written under the same per-resource advisory lock as the booking.
  The app's database role can insert and read it but not update or delete. Verification names the first broken row.
- **Access**: roles `admin`, `staff`, `viewer`; a route not listed in `POLICY` is refused. Passwords use argon2id, accounts lock for 15 minutes
  after 5 failures, sessions are opaque tokens stored hashed, logins are rate limited (X-Forwarded-For is trusted only with `TRUST_PROXY=1`).

## UI

Next.js app router, plain CSS from `design/tokens.css`, no UI library. Type is Satoshi (self-hosted, Fontshare Free Font License) and Instrument Serif. Times on the calendar are shown in each resource's own timezone, and the booking drawer also shows your zone. `npm run dev` is slow on a 2-core machine; for demos use `npm run build && npm start`.

## Public booking

An admin turns on **Let customers book this resource online** in Resources. The page is `/book/<resource id>`: pick a service, a day and a time (shown in the guest's own timezone), hold it for 10 minutes, then confirm with a name and email. The guest gets a private link, `/b/<token>`, to view or cancel without an account.

- Only times the availability query offers can be held, and a resource that is not switched on is a plain 404.
- Names and emails are stored AES-256-GCM encrypted (`FIELD_ENC_KEY`, 32 bytes, with the booking id and field name bound in as authenticated data), never appear in lists, logs or the audit trail, and are decrypted only for staff in the booking drawer.
- Only a SHA-256 of the link token is stored. Holds are rate limited per client (8 per 10 minutes) and capped at 20 live holds per resource. With `TRUST_PROXY=0` all public clients share one bucket, so set `TRUST_PROXY=1` behind your own proxy.

## API (JSON)

`POST /api/auth/login` · `GET|POST /api/resources` · `PUT /api/resources/:id/availability` · `POST /api/resources/:id/services` ·
`GET /api/availability?resourceId&from&to&(serviceId|durationMinutes)` · `GET|POST /api/bookings` ·
`POST /api/bookings/:id/(confirm|cancel|reschedule|complete|no-show)` (the last two only after the start time) · `GET /api/resources/:id/audit/verify` (`:id` can be `system`) · `PATCH /api/resources/:id` · `GET /api/bookings/:id` · `GET|POST /api/users` · `PATCH /api/users/:id` · `POST /api/auth/password` · `GET /api/resources/:id/audit` · `GET|PUT /api/resources/:id/availability` · `GET /api/services` · `GET /api/auth/me` · `POST /api/auth/logout`

## Alignment with ISO/IEC 27001:2022 Annex A

Moorly implements technical controls aligned to ISO/IEC 27001:2022 Annex A. It is not certified and makes no compliance claim.

| Annex A | Done | Not done yet |
|---|---|---|
| 8.15 Logging | hash-chained audit logs (one per resource, one for users and sign-ins), tamper tests, sign-ins and lockouts recorded | deleting the newest rows is undetectable until the head hash is anchored outside the database |
| 5.15 / 8.3 Access | deny-by-default roles, least-privilege database role, role x endpoint test | |
| 8.5 Authentication | argon2id, lockout, rate limit, 12-character minimum, sessions end on password change or disable | TOTP |
| 8.9 Configuration | environment validated at boot, placeholder secrets refused | non-root container, pinned image digests |
| 8.24 Cryptography | AES-256-GCM for guest name and email, key checked at boot | key rotation, crypto-shredding for erasure |
| 8.10 erasure, 8.8 scanning, 8.13 backup | | all still to do |

## Known limits

- The UI covers sign-in, a day/week calendar with drag-to-reschedule and a booking drawer (confirm, reschedule, cancel, complete, no-show), new bookings from free slots, resources with opening hours, services and a public-booking switch, user management (roles, disable, password reset), the audit log (per resource and a system log for users and sign-ins), a public booking page for customers, and light/dark themes. Not built yet: customer records beyond the guest's name and email, a user-facing way to list a customer's bookings, email notifications.
- No payments, calendar sync, teams or seat-count capacity.
- Seeded rows skip the audit chain (they are fixtures).
- Login rate limit: 10 attempts a minute per client IP when `TRUST_PROXY=1`, otherwise per email (a spoofed header cannot dodge it). The counter is in memory, per process.
- The app database role can create users and change a user's role, status and password hash only through the admin API; it cannot rewrite an email or remove a user, and the database refuses to demote or disable the last active admin (migrations 0005, 0006). The first admin is created by `npm run db:setup`.
- The 12-month availability query probes the exclusion index once per candidate slot; see `bench/results.md` for what that costs on this hardware.
- Source is plain JavaScript for now.
