# Benchmark results

Measured on: Intel(R) Core(TM) i7-6500U CPU @ 2.50GHz, 4 logical cores, 7.9 GB RAM, Node v20.19.0. Postgres runs in Docker with `mem_limit` 384m (docker-compose.yml). App DB pool size: 10.
The load generator and the server share these same cores, so the HTTP numbers are what this machine does with both running, not what the server alone can do.

## Storage and availability query (PostgreSQL 16.16)

| Measure | Value |
|---|---|
| bookings in table | 100000 |
| bytes per row, heap + indexes | 215 (heap 109, indexes 105) |
| table total | 20.5 MB |
| projection to 1,000,000 rows (linear, from the row above) | 205 MB |
| 12-month availability query, p50 / p95 / p99 / max | 205.5 ms / 371.3 ms / 680.8 ms / 973.3 ms (K = 300 random resources) |
| slots returned per query (avg) | 4017 |
| plan uses `booking_no_overlap` | yes; sequential scan on booking: no |

Full plan: [explain-availability.txt](explain-availability.txt). Raw timings: `results.json`.

## HTTP (`next build && next start`)

- Same-slot race: 200 concurrent HTTP requests, DB pool 10: {"201":1,"409":199} in 2825 ms.
- availability12m: 8 workers, 15 s, 85 requests, 5.4 req/s, p50 1414.4 ms, p95 1974.4 ms, p99 2598.4 ms, status {"200":85}
- bookingWrites: 8 workers, 15 s, 1538 requests, 101.6 req/s, p50 71.8 ms, p95 127.5 ms, p99 244.7 ms, status {"201":1538}
