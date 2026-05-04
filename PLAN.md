# Booking engine portfolio project: plan (consolidated 2026-12-01)

## What we are building
An open-source booking system that cannot double-book, with proof anyone can run.
A business lists resources (chairs, rooms, people, units). Customers book a time. The
**database** refuses overlapping bookings, so concurrent requests cannot take the same slot.
Own brand, MIT licence. Not a fork.

## Reference (reverse engineering target)
- **Cal.diy `main` @ commit `ae027bb70e694e2d2c44569f398d6cbcee0389b1` (2026-11-13).**
- Package files still say 6.2.0, but do NOT pin to tag `v6.2.0`: it is dated 2026-03-01, before the
  April 2026 closed-source split, so it is the old combined Cal.com tree.
- Verified on a shallow clone (not built or run): `packages/prisma/schema.prisma`, `model Booking`
  starts at line 851 on that commit. Only `idempotencyKey @unique` plus plain `@@index` entries.
  No `EXCLUDE USING`, `tstzrange` or `btree_gist` anywhere in `packages/prisma/`.
- Permalink to the commit, not the branch. No code copied; state the MIT licence and no affiliation.

## Corrections to the original plan
1. The `naive` path needs its own table/schema WITHOUT the constraint, otherwise it gets 23P01 and
   cannot double-book. Use `demo_booking_naive` and `demo_booking_correct`.
2. Constraint predicate: `WHERE status IN ('held','confirmed')`, not `<> 'cancelled'`.
3. Hash-chained audit log serialises writers. Chain per resource, under the same
   `pg_advisory_xact_lock(resource)` the booking already takes.
4. Confirm `btree_gist` supports the `resource_id` type on PG16 (use bigint if unsure). Prisma needs
   `Unsupported("tstzrange")`; booking and availability go through raw SQL.

## Features
**P0**: generic resources (IANA tz, buffer); services; weekly availability rules + exceptions expanded
at query time; slot bookings and date-range bookings on one engine; lifecycle
(held/confirmed/cancelled/completed/no_show/expired); atomic reschedule; idempotency keys; block-outs
as `kind='block'`; naive vs correct paths.
**P1**: pooled "any available"; recurring series across DST; guest booking via hashed token;
ICS feed + .ics download; utilisation report; transactional outbox + Mailpit.
**P2**: drag-to-reschedule; embeddable widget; PWA manifest.
**Out**: payments/Stripe, two-way calendar sync, teams/orgs/SSO/workflows, multi-vendor marketplace,
seat-count capacity (documented limit), memberships/coupons/pricing, waitlist, i18n, native apps.
Note: the pending profile skill swap adds `Stripe API`; this project does not back it.

## UI decisions
- No command search. No "Prove" section in the product.
- Sidebar: Operate (Calendar, Resources, Services), Manage (Reports, Audit log), Settings.
- `npm run prove` runs concurrency, DST, authz matrix, audit-chain tamper, erasure and volume checks,
  prints results and writes `docs/evidence/<date>/` (JSON + static `index.html`, same theme).
  Trade-off: no live clickable race in the app; screenshot comes from the report, video from a
  recording of `npm run prove`. A hidden `/demo` route remains an option.
- Layout: breadcrumbs replace page titles; floating resizable + collapsible glass sidebar; retractable
  right drawer; avatar + chevron top-right; tooltips on icon-only controls and non-obvious states.

## ISO 27001 (technical controls + evidence only; no SoA / risk register)
Claim wording: "implements technical controls aligned to ISO/IEC 27001:2022 Annex A". Never "compliant" or "certified".
| Annex A | Mechanism | Evidence |
|---|---|---|
| 8.15 Logging | per-resource HMAC hash-chained audit log; app role cannot UPDATE/DELETE | tamper test names broken row |
| 5.15 / 5.18 / 8.3 | deny-by-default RBAC, least-privilege DB roles | role x endpoint matrix, grants dump |
| 8.5 Authentication | argon2id, rate limit, lockout, optional TOTP | brute-force and MFA tests |
| 8.24 Cryptography | AES-256-GCM fields, key id, HMAC blind index | not-plaintext + rotation tests |
| 8.10 / 5.34 Erasure, PII | retention job; crypto-shredding (per-subject key) keeps chain valid | erase, restore a pre-erasure dump, subject unreadable |
| 8.11 / 8.33 | PII-free logs; synthetic-only seed data | log scan, seeder check |
| 8.8 / 8.28 / 8.29 | CI: npm audit/OSV, Trivy, gitleaks, SBOM | CI reports, sbom.json |
| 8.9 Configuration | env validation at boot, non-root container, pinned digests | boot-failure test |
| 8.13 Backup | scripted backup + restore drill | timed restore log |
| 8.6 Capacity | stress benchmark | bench/results.md |
Volume encryption is documented only (cannot be demonstrated on Docker Desktop). Priority: P0 audit chain,
RBAC, auth hardening, secrets, DB roles; P1 field encryption, crypto-shred, CI scans, restore drill; P2 TOTP,
external chain anchoring. Estimate: +1 to 1.5 weeks on the 4 to 6 week plan.

## Measured claims (report what 2 cores actually achieve)
1. Concurrency: N same-slot requests, exactly 1 succeeds on `correct`; report HTTP N and DB pool size.
2. Volume: measure bytes/row on 100k sample first; p95 of 12-month availability query.
3. Time: DST across several zones incl. southern hemisphere and Asia/Kolkata, 0 incorrect slots.

## Build order
1 housekeeping + `.wslconfig` (confirm before deleting anything) | 2 `docs/prior-art.md` | 3 schema +
constraint, concurrency test first | 4 availability query + indexes via EXPLAIN | 5 API, RBAC, audit |
6 seeder + stress harness | 7 frontend (design unblocked) | 8 brand + release.
Steps 1 to 6 are independent of the design.

## Open items
- Satoshi font files (Fontshare blocked download here): add to `/fonts`.
- Guest-token booking, no customer accounts: confirm.
- Stripe: keep off the profile, or add a test-mode deposit phase?
- `#FF8A7A` status colour is an addition to the four brand colours: confirm.
- Hidden `/demo` race route: yes or no.

## Package contents
- `design/screens/`: themed screens (calendar, reports, public booking, theme spec, proof report)
- `design/wireframes-v0/`: first grayscale wireframes (superseded, layout only)
- `design/source/`: `theme.html` (renders all frames) + Instrument Serif
- `design/tokens.css`: theme tokens
- `reference/original-plan.md`: the plan as first supplied
