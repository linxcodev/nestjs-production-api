# nestjs-production-api

[![CI](https://github.com/linxcodev/nestjs-production-api/actions/workflows/ci.yml/badge.svg)](https://github.com/linxcodev/nestjs-production-api/actions/workflows/ci.yml)
![NestJS 12](https://img.shields.io/badge/NestJS-12-E0234E?logo=nestjs&logoColor=white)
![PostgreSQL 17](https://img.shields.io/badge/PostgreSQL-17-4169E1?logo=postgresql&logoColor=white)
![Redis 7](https://img.shields.io/badge/Redis-7-DC382D?logo=redis&logoColor=white)

An orders API for a card-printing production floor, seeded with **1,000,000 orders**. It shows,
with measured numbers and query plans, how a production report goes from **47 seconds to 0.2
seconds**, and to **2 ms** once Redis serves it.

> **Why this exists.** I run the backend of a production and card-printing system that handles
> about 30,000 orders a day for 50 people across production, warehouse and admin. There, a core
> production report went from 5 minutes to 0.5 seconds through a query rewrite, indexing and Redis
> caching. That code is private, so this repo rebuilds the same problems on synthetic data at the
> same volume (1M orders = 20 days at 50k/day), where anyone can run the numbers again.

## Results

Measured by [`npm run bench`](scripts/benchmark.ts) on a laptop (Intel i3-1215U, 8 threads,
PostgreSQL 17 in Docker). Full output: [benchmarks/RESULTS.md](benchmarks/RESULTS.md). Every
query plan: [benchmarks/explain/](benchmarks/explain/).

### Daily production report: 21 days, 1M orders

| Step | Time | vs. original |
| --- | ---: | ---: |
| 1. Original: one correlated subquery per cell, no indexes | 47.41 s | 1× |
| 2. Add indexes only, query unchanged | 17.77 s | 2.7× |
| 3. Rewrite as one `GROUP BY`, no indexes | 616 ms | 77× |
| 4. Rewrite + indexes + extended statistics | **202 ms** | **235×** |
| 5. Served from Redis (HTTP round trip, p50) | **1.86 ms** | 25,000× |

Under load (20 concurrent clients) the uncached report manages **6 req/s**. From Redis it serves
**3,189 req/s** at a 5 ms p50.

### Orders list: one page of 20

| Query | Before | After | Speed-up |
| --- | ---: | ---: | ---: |
| First page, no filter | 548 ms | 1.81 ms | 303× |
| `status=printing` | 132 ms | 1.72 ms | 77× |
| `customerId=1` (the biggest customer) | 97 ms | 0.98 ms | 99× |
| Page at row 500,000 | 993 ms | 1.42 ms | **699×** |

Before means `LIMIT/OFFSET` plus `COUNT(*)` on every request, with no secondary indexes. After
means keyset pagination on composite indexes. Over HTTP the list endpoint went from **30 to 1,311
req/s**.

Database times are medians over repeated runs with a warm cache, measured from Node. They
include the driver round trip, not only the `Execution Time` that EXPLAIN reports. Expect about
±30% between runs on a laptop.

## What made the difference

### 1. The report: stop scanning the table 378 times

The original report asks for one cell at a time
([`legacyDailyReportSql`](src/reports/reports.sql.ts)):

```sql
SELECT d::date, s.status,
       (SELECT count(*) FROM orders o
        WHERE (o.created_at AT TIME ZONE 'Asia/Jakarta')::date = d::date
          AND o.status = s.status) AS orders,
       (SELECT sum(quantity) ...) AS cards,
       (SELECT sum(total_amount) ...) AS revenue
FROM generate_series(:from, :to, '1 day') d
CROSS JOIN unnest(:statuses) s(status)
```

That is 21 days × 6 statuses × 3 metrics = **378 full scans** of a million rows
([plan](benchmarks/explain/before-report-legacy.txt)):

```
SubPlan 1
  ->  Aggregate  (actual time=118.885..118.886 rows=1 loops=126)
        ->  Seq Scan on orders o  (actual time=79.372..118.470 rows=7937 loops=126)
              Filter: ((status = s.status) AND (((created_at AT TIME ZONE 'Asia/Jakarta'))::date = (d.d)::date))
              Rows Removed by Filter: 992063
Execution Time: 46046.562 ms
```

**Indexes alone don't fix it (step 2).** Postgres can now use the `status` index, but the date
condition wraps `created_at` in a function, so it can't narrow the scan by date. Each subquery
still reads every order with that status, and for `shipped` that is 85% of the table, 63 times
over.

**The rewrite reads each row once** ([`dailyReportSql`](src/reports/reports.sql.ts)):

```sql
SELECT (o.created_at AT TIME ZONE $tz)::date AS day, o.status,
       count(*), sum(o.quantity), sum(o.total_amount)
FROM orders o
WHERE o.created_at >= (:from::timestamp AT TIME ZONE $tz)      -- sargable range,
  AND o.created_at <  ((:to + 1)::timestamp AT TIME ZONE $tz)  -- not a function on the column
GROUP BY 1, 2
```

The service fills in the zero cells, so the response matches the original row for row. An e2e
test checks that the two strategies return identical rows.

**Extended statistics matter more than the index here (step 3 → 4).** Postgres has no statistics
for the expression `(created_at AT TIME ZONE ...)::date`, so it estimated **999,800 groups**
instead of 58. That guess ruled out a parallel aggregate
([plan](benchmarks/explain/before-report-rewritten.txt)). One `CREATE STATISTICS` on the
expression fixed the estimate, and the planner switched to a parallel aggregate across 2 workers plus the leader
([plan](benchmarks/explain/after-report-rewritten.txt)):

```sql
CREATE STATISTICS stx_orders_report_day_status
  ON ((created_at AT TIME ZONE 'Asia/Jakarta')::date), status FROM orders;
```

For shorter ranges, such as the last 7 days, the range predicate also uses
`idx_orders_created_at_id`. That index `INCLUDE`s every column the report reads.

### 2. Redis: cache-aside with versioned keys

[`CacheService`](src/redis/cache.service.ts) wraps the report:

- **Versioned namespace.** Keys look like `report:daily-production:v{n}:{tz}:{from}:{to}`. When an
  order changes status, the code runs `INCR` on the version, which invalidates every cached range
  at once (O(1), no `KEYS`/`SCAN`). Old keys expire by TTL.
- **Single flight.** Concurrent misses for the same key share one database query, so an expired
  key under load doesn't send 20 copies of a 200 ms aggregate to Postgres.
- **Fails open.** If Redis is down, requests are served from Postgres and a warning is logged.
- `X-Cache: HIT | MISS | BYPASS` and `Server-Timing` headers make the behavior visible.
  `Cache-Control: no-cache` skips the cache.

### 3. Orders list: keyset pagination on composite indexes

`OFFSET 500000` makes Postgres produce and discard 500,000 sorted rows. In the "before" plan
that is a parallel sort spilling **51 MB to disk** on every request, plus a `COUNT(*)` over the
whole table ([plan](benchmarks/explain/before-list-deep-page.txt)). The cursor endpoint seeks
instead:

```sql
WHERE status = $1 AND (o.created_at, o.id) < ($cursor_ts, $cursor_id)
ORDER BY o.created_at DESC, o.id DESC
LIMIT 21          -- one extra row says whether there is a next page
```

Every index ([`order-indexes.ts`](src/database/order-indexes.ts)) is
`(<equality filter>, created_at DESC, id DESC)`, so a page is read in order straight off the
index, with no sort, and page 25,000 costs the same as page 1. `id` breaks ties between orders
created in the same millisecond. The cursor is opaque (base64url), and `created_at` is
`timestamptz(3)` so it round-trips through a JS `Date` exactly.

A cursor also stays correct while data changes. New orders arriving during a scroll don't shift
rows onto the next page, which `OFFSET` does. There is an e2e test for that.

## API

Swagger UI at **`/docs`** once the app runs.

| Method | Path | |
| --- | --- | --- |
| `GET` | `/v1/orders` | Cursor pagination. Filters: `status` (one or many), `customerId`, `productionLine`, `createdFrom`, `createdTo`, `limit` ≤ 100 |
| `GET` | `/v1/orders/:id` | One order with customer and product |
| `PATCH` | `/v1/orders/:id/status` | Status transition: `pending → printing → quality_check → packed → shipped`. Returns 409 on an illegal move |
| `GET` | `/v1/reports/daily-production?from&to` | Cached report. `strategy=legacy` runs the original query |
| `GET` | `/v1/orders/legacy` | OFFSET + COUNT version, kept as the benchmark baseline |
| `GET` | `/health`, `/ready` | Liveness. Readiness checks Postgres and Redis and returns 503 while shutting down |

```bash
curl 'localhost:3000/v1/orders?status=printing,quality_check&productionLine=3&limit=2'
```

```json
{
  "data": [
    {
      "id": "1000000",
      "orderNo": "ORD-001000000",
      "status": "quality_check",
      "productionLine": 3,
      "quantity": 100,
      "totalAmount": "4710000.00",
      "createdAt": "2026-11-26T12:59:07.327Z",
      "updatedAt": "2026-11-26T12:59:07.327Z",
      "customer": { "id": 19308, "name": "Customer 19308" },
      "product": { "id": 38, "sku": "SKU-0038", "name": "Member card #38" }
    },
    { "id": "999994", "status": "printing", "...": "..." }
  ],
  "pageInfo": {
    "limit": 2,
    "hasNextPage": true,
    "nextCursor": "WyIyMDI2LTExLTI2VDEyOjU4OjU2LjkwM1oiLCI5OTk5OTQiXQ"
  }
}
```

Other production details:

- **Atomic status transitions.** A single `UPDATE ... WHERE status = ANY(allowed sources)` does
  both the check and the write, so of two operators moving the same order at once, exactly one
  wins. There is an e2e test for that.
- **Timeouts.** `statement_timeout` (default 30 s) stops runaway queries from holding pool
  connections. A timed-out report returns `504`, not `500`.
- **Configuration.** Environment variables are validated with Zod at boot. Request validation
  uses Zod schemas with `StandardSchemaValidationPipe`.
- **Shutdown and timeouts.** The app shuts down gracefully, and its keep-alive and header
  timeouts are set longer than a load balancer's idle timeout.

## Run it

Requires Docker and Node 24 (or Node 22 with npm 11).

```bash
docker compose up -d postgres redis
npm ci
npm run seed          # migrations + 1,000,000 orders, ~45 s
npm run start:dev     # http://localhost:3000/docs
```

Or run everything in containers:

```bash
docker compose up -d --build
docker compose exec api node dist/cli/seed.js
```

Reproduce the benchmark (about 5 minutes; most of it is the 47-second legacy report, run several
times):

```bash
npm run build && npm run bench    # writes benchmarks/RESULTS.md and benchmarks/explain/*
```

Tests:

```bash
npm test              # unit tests
npm run test:e2e      # e2e against real Postgres + Redis (uses the orders_test database)
```

The e2e suite seeds 6,000 orders with a fixed random seed. It covers pagination correctness
(walking every page against a SQL ground truth), every filter, validation errors, rows that shift
mid-scroll, concurrent status updates, legacy vs. optimized report equality, Jakarta day
boundaries, and cache hit, bypass and invalidation.

CI ([.github/workflows/ci.yml](.github/workflows/ci.yml)) runs lint, typecheck, unit tests and
build. It also runs the e2e suite against Postgres 17 and Redis 7 service containers and builds
the Docker image.

## Layout

```
src/
  orders/        controller, service, Zod schemas, SQL builders, status state machine
  reports/       daily report: legacy and optimized SQL, cache, dense grid
  redis/         CacheService: versioned cache-aside, single flight, fail-open
  database/      migrations, index definitions, generate_series seeder
  health/        /health and /ready (Terminus)
  cli/seed.ts    seeding entry point (also shipped in the Docker image)
scripts/benchmark.ts   before/after benchmark: EXPLAIN ANALYZE + autocannon
test/                  e2e suites
benchmarks/            generated results and query plans
```

The hot paths use hand-written SQL built by pure functions
([`orders.sql.ts`](src/orders/orders.sql.ts), [`reports.sql.ts`](src/reports/reports.sql.ts)).
The benchmark runs `EXPLAIN ANALYZE` on exactly the statements the API sends. TypeORM handles
the connection, entities and migrations.

## Trade-offs, and what I'd do next

- **Indexes cost writes.** Four secondary indexes add about 175 MB on 1M rows and slow every
  insert. At 50k orders a day (about 0.6 per second) that is cheap. At 100× that volume, I would
  check `pg_stat_user_indexes` and drop the indexes nothing reads.
- **The report is still O(rows in range).** For ranges over months I would keep a
  `daily_production` rollup table updated incrementally, so a report reads 126 rows instead of
  1M.
- **The cache can be up to one TTL stale** if data changes outside the API. The API itself
  invalidates the cache on every status change.
- **`CREATE INDEX CONCURRENTLY`** for adding these indexes to a live table. The migration here
  targets a fresh database.
- **Multi-status filters** (`status=a,b`) use the `created_at` index plus a filter. That is fine
  for common statuses. A rare combination would justify a `UNION ALL` of per-status seeks.

## License

MIT
