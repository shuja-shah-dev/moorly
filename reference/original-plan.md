# Portfolio Project: Open-Source Scheduling Product (own brand)

## Context

Shuja's Upwork account (live, `~01475cab520ce6cbff`) has **0 jobs, 0 feedback**. Profile rewritten 2026-11-25: title `Senior Full-Stack Engineer | SaaS, Kubernetes, Vision AI | ISO 27001`, $40/hr. The gap is portfolio evidence, not positioning.

**Existing portfolio:**
- **ChroTrack** (`C:\Personal_Proj\time-tracking-proj-estimates`, GitHub `shah-shuja-dev/chrotrack`) — PHP/Symfony/MariaDB time tracking + invoicing; AGPL fork of Kimai, attributed in `NOTICE`. Has Docker Compose, demo seeder, Loom walkthrough, screenshots. **Not yet on the Upwork profile.** Proves modernisation, reverse engineering, anti-slop, CRM, data hammering.
- **NetNet** — client CRM, already on the profile.

So **SaaS, CRM and ERP are covered.** A third business-CRUD app adds nothing.

**Hardware (binding):** Intel i7-6500U (2 cores / 4 threads), 7.9 GB RAM, 11.5 GB free on C:, no NVIDIA GPU, no budget. Docker Desktop + WSL2 (Ubuntu) working. This killed the earlier GPU/vision and Kubernetes options.

**User's direction, as given:**
1. Target something *normal* full-stack that competitors struggle with.
2. Effort goes into the build, data hammering and stress testing.
3. Reverse-engineer an open-source product for design and missing attributes — **reference, not fork**.
4. **Modern design, to stand out.** Design philosophy to be supplied by the user via reference.
5. **Add ISO attributes and evidence** — technical controls, not paperwork.
6. **Ship it as our own open-source brand.**

Items 4–6 expand scope beyond item 2. Accepted as the user's decision; realistic timebox is **4–6 weeks part-time**, not 2–3.

**Intended outcome:** an own-brand open-source scheduling product in the highest-demand normal full-stack category, modern where incumbents are dated, correct where they race, with ISO technical controls and reproducible evidence.

## Why scheduling/booking

Live Upwork data (2026-12-01): wedding venue booking, multi-barber booking, membership + booking, hotel reservations, catering booking/kitchen/delivery, Airbnb-style marketplace, rental PWA marketplace. Budgets $1,000–$15,000. **Every one shows "50+ proposals"**, skill tags mostly bare `PHP`, `JavaScript`, `Web Development`. Highest-volume normal category, lowest-sophistication competition.

And it's the category where standard implementations are provably wrong:
1. **Double-booking** — `SELECT`-then-`INSERT` races; both requests pass the check, both insert.
2. **Timezone/DST** — naive local timestamps break across DST transitions and cross-zone bookings.
3. **Availability at volume** — expanding recurring rules across a 12-month calendar degrades without the right indexing.

## The reverse-engineering target: Cal.diy

Verified 2026-12-01 by reading the repo directly.

**Cal.com moved its commercial codebase to closed source on 2026-04-15**, citing AI-driven security risk. What remains public is **Cal.diy** (`github.com/calcom/cal.diy`), **MIT licensed** — more permissive than Kimai's AGPL, so no copyleft entanglement either way. 50.5k stars, 15.8k forks, 16,517 commits, actively maintained (last commit 2026-11-13), 1.2k open issues, 484 open PRs.

Its README states: *"It is strictly recommended for personal, non-production use"* and *"For any commercial and enterprise-ready scheduling infrastructure, use Cal.com, not Cal.diy"*. **That is a recommendation, not a licence term** — and it is the story: the market-leading open scheduler went closed, and the community edition left behind is disclaimed for production.

**README states removed:** *"Teams, Organizations, Insights, Workflows, SSO/SAML, and other EE-only features have been removed."* Those are the missing attributes, pre-identified by upstream. (Note: `schema.prisma` still declares `SchedulingType{ROUND_ROBIN, COLLECTIVE, MANAGED}`, `Team`, `Membership`, `OrganizationSettings`, `IdentityProvider{…SAML, AZUREAD}` and `Host.priority/weight` — so schema remnants exist whether or not the features function. Verify behaviour before claiming anything about it.)

**The key finding.** In `packages/prisma/schema.prisma`, the `Booking` model has **no unique constraint and no exclusion constraint on time ranges**. The only uniqueness guard is `idempotencyKey String? @unique` — which catches exact duplicate submissions, not overlaps. Every time-related guard is a plain `@@index`: `[startTime, endTime, status]`, `[userId, endTime]`, `[userId, status, startTime]`, `[eventTypeId, status]`. Overlap prevention therefore lives in application code, not the database.

**Why that gap plausibly exists, and why it matters here:** Prisma's schema language has no primitive for a Postgres `EXCLUDE USING gist` constraint. Expressing one requires dropping to a raw SQL migration. This project does exactly that — which is both the differentiator and a concrete, checkable piece of database knowledge.

**Why reference and not fork:** Cal.diy requires `MAX_OLD_SPACE_SIZE=4096` minimum (dev docs suggest `16384`; release scripts use `12288`) against 7.9 GB total RAM, is a Yarn 4 / Turborepo monorepo spanning `apps/*`, `apps/api/*`, `packages/*`, `packages/features/*`, `packages/platform/*` against 11.5 GB free disk, and has documented Windows breakage (symlink cloning, `.env` symlink replacement, Turbo failing to inject root env). Forking risks losing days to OOM before any original work exists. Referencing keeps every narrative benefit, costs nothing, and avoids a third fork in a three-item portfolio.

**Honesty rules.** No Cal.diy code is copied. The write-up names it as the reference and prior art, states the licence, links the schema line being critiqued so the claim is checkable, and does not imply affiliation. Critique stays technical and specific — never "they got it wrong", but "this constraint is absent, here is what its absence permits, here is the test".

## Approach

**One engine, generic `resource` abstraction** — covers barbers, practitioners, venue rooms, rental units from one build, matching the widest set of postings.

### Stack
- **PostgreSQL 16** — the correctness mechanism is Postgres-specific; non-negotiable
- **Next.js 15 + TypeScript** (single app, *not* a monorepo — this is what keeps it buildable on 2 cores)
- **Prisma** for the ORM + **raw SQL migration** for the exclusion constraint — deliberately mirrors the real-world gap
- **React + Tailwind** frontend — design direction pending user reference
- **Docker Compose** one-command local run, mirroring ChroTrack's pattern

Chosen so that React, TypeScript, Next.js and PostgreSQL — four declared profile skills — are all exercised, and so the product sits credibly in the same space as the reference.

### Core correctness mechanism

Overlap is prevented **in the database, not the application**:

```sql
CREATE EXTENSION btree_gist;

-- `blocked` is a stored tstzrange: the booking's span plus its turnaround buffer,
-- maintained by a BEFORE INSERT/UPDATE trigger (not computed inline).
ALTER TABLE booking ADD CONSTRAINT no_overlap
  EXCLUDE USING gist (
    resource_id WITH =,
    blocked     WITH &&
  ) WHERE (status <> 'cancelled');
```

Overlap becomes physically impossible regardless of request concurrency or how careless later application code is. Turnaround/cleaning buffer folds into `blocked` so it cannot be bypassed.

**Why `blocked` is stored, not inline.** Postgres requires exclusion-constraint expressions to be IMMUTABLE. `timestamptz + interval` is only STABLE — day/month intervals depend on the session `TimeZone` — so the obvious `tstzrange(starts_at, ends_at + buffer, '[)')` is **rejected at migration time**. Confirm before building on it:

```sql
SELECT provolatile FROM pg_proc WHERE oid = 'timestamptz_pl_interval'::regproc;  -- 's' = stable
```

**No retry on conflict.** SQLSTATE `23P01` means the slot is taken: return `409` immediately.

All instants stored `timestamptz`; every resource carries an **IANA timezone** string. Recurring availability stored as rules, expanded at query time — never pre-materialised as naive local times.

### Headline demonstration — ship both paths

Two booking implementations behind one API:

| Path | Implementation | Expected under load |
|---|---|---|
| `naive` | `SELECT` availability → `INSERT` (the common pattern, and the shape Cal.diy's schema permits) | double-books |
| `correct` | Exclusion constraint, `23P01` → `409` | 0 double-bookings |

Identical stress test against both, results published as a table. Not "I write solid code" — a reproducible before/after a stranger runs with one command.

**It must be visible.** Upwork portfolios show images, video and short text; nobody there reads a repo. So the UI carries a **race-demo view**: pick a slot, choose a path, fire N concurrent requests, watch success and double-booking counts land live. That is the stress test made visible, not extra scope, and it gives the screenshot and video moment a calendar alone wouldn't.

### ISO 27001 technical controls (+ evidence)

Controls only — no statement of applicability or risk register. Each ships with a test that produces the evidence:

| Control | Implementation | Evidence artefact |
|---|---|---|
| Audit trail integrity | Append-only log, each row hash-chained to its predecessor | Tamper-detection test: mutate a row, verification fails and names the break |
| Access control | Role-based permissions enforced server-side, denial by default | Authorisation matrix test: every role × every endpoint |
| Data retention & erasure | Retention policy per entity; subject-erasure routine | Test proving erased records leave no residue in audit log or backups |
| Encryption at rest | Postgres volume encryption documented; sensitive columns encrypted | Documented configuration + a test that stored values are not plaintext |
| Secrets handling | No secrets in repo or image; env-injected, startup validation | CI secret-scan + a test that boot fails on a missing/weak secret |

Evidence lands in `docs/evidence/` as generated output, not prose claims. This is what the profile's ISO 27001 line implies and currently has nothing behind it.

### Measured claims — the three deliverable numbers

1. **Concurrency.** N concurrent same-slot requests → exactly 1 succeeds. Target N=500 at the HTTP level through a bounded pool (Postgres defaults to `max_connections=100`; 500 raw DB connections is *not* the claim). **Report both HTTP-level N and DB pool size.** Naive vs correct, side by side.
2. **Volume.** Millions of bookings across ~200 resources over 3 years; p95 of the 12-month availability query. **Measure bytes-per-row on a 100k sample first** — 11.5 GB free disk is the real ceiling. Do not promise a row count before measuring it.
3. **Time correctness.** DST transitions across several zones, including a southern-hemisphere zone and a half-hour offset (`Asia/Kolkata`) → 0 incorrect slots.

Report concurrency actually achieved on 2 cores. The load generator competes with Postgres for CPU; an honest smaller number beats an inflated one.

## Build order

0. **BLOCKING INPUT — design reference.** The user supplies the design philosophy reference. Frontend work (step 7) cannot start without it; everything up to step 6 is independent and proceeds meanwhile. Do not invent a visual direction.
1. **Housekeeping.** `docker system df`, then prune unused images/build cache/volumes. On Windows this frees space *inside* the Docker/WSL `.vhdx` and does not return to `C:` until the virtual disk is compacted — a separate step. **Nothing deleted without the user confirming first; no other folders on `C:` touched.** Then cap WSL via `%USERPROFILE%\.wslconfig` (`memory=4GB`, `processors=2`).
2. **Reverse-engineering notes.** Read Cal.diy's `schema.prisma` and booking/availability code. Produce `docs/prior-art.md`: its domain model, the stripped feature list, the constraint gap with a permalink to the exact line, and what this project does differently. This is the research artefact the narrative rests on — written before any code.
3. **Schema + constraint.** `resource`, `availability_rule`, `booking`, `customer`, `audit_log`. Exclusion constraint via raw SQL migration from the first commit. **Write the concurrency test before the booking endpoint** — it must fail against `naive`, pass against `correct`.
4. **Availability query.** Rule expansion + free-slot computation. Index strategy driven by `EXPLAIN (ANALYZE, BUFFERS)`, not guesswork.
5. **API.** Resources, availability lookup, create/reschedule/cancel. Idempotency key on create. RBAC and audit-log writes land here, not bolted on later.
6. **Seeder + measurement + stress harness.** `seed:demo` for screenshots (ChroTrack's scoped-seed pattern); `seed:bulk` for volume. Same-slot thundering herd plus sustained mixed read/write. Record p95/p99 and double-booking counts for both paths.
7. **Frontend** *(needs step 0)*. Calendar, slot picker, booking management, race-demo view. Light/dark.
8. **Brand + release.** Name, logo, README with results table and `EXPLAIN` output, CHANGELOG, LICENSE, DEPLOY.md, demo video. Hardware spec and `.wslconfig` stated plainly so every number is reproducible in context.

## Critical files (new project; nothing existing is modified)

Proposed root: `C:\Personal_Proj\<brand>` (named at step 8)

- `prisma/schema.prisma` + `prisma/migrations/*_no_overlap/migration.sql` — the raw-SQL exclusion constraint
- `src/server/booking/service-naive.ts`, `src/server/booking/service-correct.ts` — the two paths
- `src/server/availability/` — rule expansion, slot computation
- `src/server/audit/` — hash-chain append + verification
- `tests/concurrency.test.ts` — thundering herd, written first
- `tests/dst.test.ts` — timezone/DST cases
- `tests/authz.test.ts` — role × endpoint matrix
- `tests/audit-tamper.test.ts` — chain verification
- `bench/` — seeder, stress harness, `bench/results.md`
- `docs/prior-art.md`, `docs/evidence/`
- `app/` — Next.js routes and UI
- `docker-compose.yml`, `README.md`

**Reuse from ChroTrack as pattern references, not code** (it is AGPL PHP; copying it into an MIT-adjacent TypeScript project would be a licence error):
- `README.md` — structure, screenshot table, "Run it" section
- `docker-compose.yml` + `docker-entrypoint.sh` — one-command run with DB healthcheck
- `DEVELOPMENT.md`, `DEPLOY.md`, `CHANGELOG.md` — documentation standard already set
- `chrotrack:seed:demo` — seed scoped to leave existing accounts alone

## Verification

Every claim reproducible by a stranger via `docker compose up` plus one command:

1. `npm run test:concurrency` — exactly 1 of 500 concurrent same-slot requests succeeds on `correct`; `naive` double-books. (If `naive` *fails* to double-book, the race wasn't reproduced — raise concurrency until it does.)
2. `npm run test:dst` — all DST/offset cases pass.
3. `npm run test:authz` / `test:audit` — full role matrix passes; tampering is detected and localised.
4. `bench/run.sh` — seeds, runs both stress profiles, writes `bench/results.md`. Re-running reproduces the numbers within noise.
5. `EXPLAIN (ANALYZE, BUFFERS)` on the availability query, captured in the README, shows index usage and no sequential scan on `booking`.
6. Manual: book a slot in the UI, confirm the overlapping slot disappears; attempt the overlap directly via API and confirm a clean `409`, not a `500`.
7. Verify the Postgres immutability claim (step 3) empirically before relying on the stored-column design.

## Out of scope

Kubernetes, Stripe/payments, multi-tenancy, device bridges, notifications. ISO **paperwork** (statement of applicability, risk register, Annex A mapping) — controls and evidence only, per the user's choice.

## Separate, non-build items (hours, not weeks)

- **Add ChroTrack to the Upwork profile.** Finished, documented, has a Loom walkthrough, not on there. Keep the Kimai fork relationship explicit as `NOTICE` already does.
- **Profile visibility is `upwork_users_only`** — Google and logged-out visitors can't see the profile or any portfolio item. Flipping it is free.
- **Pending skills swap** — drop `Database Architecture`, `Edge AI`, `AWS Development`; add `Stripe API`, `API Development`, `Software Architecture & Design`.
