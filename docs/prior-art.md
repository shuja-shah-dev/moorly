# Prior art: Cal.diy

Moorly is not a fork. No Cal.diy code is copied. Cal.diy is MIT licensed and is used here
only as a reference for its domain model. Moorly has no affiliation with Cal.com or Cal.diy.

## Pinned reference

- Repository: `github.com/calcom/cal.diy`
- Commit: [`ae027bb`](https://github.com/calcom/cal.diy/tree/ae027bb70e694e2d2c44569f398d6cbcee0389b1)
  (`main`, 2026-11-13). Package files on that commit still read `6.2.0`, but tag `v6.2.0`
  (2026-03-01) predates the April 2026 closed-source split, so it is the old combined Cal.com
  tree and is not used as the reference.
- File: [`packages/prisma/schema.prisma`, `model Booking` (line 851)](https://github.com/calcom/cal.diy/blob/ae027bb70e694e2d2c44569f398d6cbcee0389b1/packages/prisma/schema.prisma#L851)

Checked by reading a shallow clone of that commit. It was not built or run.

## What the schema guards, and what it does not

| Guard on `Booking` | Kind | Stops overlapping bookings? |
|---|---|---|
| `idempotencyKey String? @unique` | unique | No. It catches a repeated submission with the same key, not two different requests for the same time. |
| `@@index([startTime, endTime, status])` and the other `@@index` entries | plain btree index | No. An index speeds up a lookup. It refuses nothing. |

`packages/prisma/` contains no `EXCLUDE USING`, no `tstzrange` and no `btree_gist`. So on that
commit, preventing an overlap is the job of application code. In a check-then-insert flow, two
concurrent requests can both see a free slot, and both inserts succeed.

Prisma's schema language has no way to declare a Postgres exclusion constraint. Adding one means
writing a raw SQL migration, and that is the gap this project targets.

## What Moorly does differently

```sql
EXCLUDE USING gist (resource_id WITH =, blocked WITH &&)
  WHERE (status IN ('held', 'confirmed'))
```

- `blocked` is the booking's span plus the resource's turnaround buffer, as a half-open `[)`
  range. A trigger sets it on every insert and update, so the buffer cannot be skipped.
- It is a stored column, not an inline expression, because Postgres only accepts IMMUTABLE
  expressions in an exclusion constraint, and `timestamptz + interval` is STABLE. This was
  checked on PostgreSQL 16: `provolatile = 's'`, and the inline form fails with
  `functions in index expression must be marked IMMUTABLE`.
- A request that loses a race gets SQLSTATE `23P01` and returns `409`. It is not retried.

The claim is checked by `npm test` (`test/concurrency.test.js`). It runs the same
concurrent requests against the naive table (no constraint) and the constrained table.
