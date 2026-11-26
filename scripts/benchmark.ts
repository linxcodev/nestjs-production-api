/**
 * Before/after benchmark on the seeded database.
 *
 *   npm run seed && npm run bench
 *
 * 1. BEFORE: drops the performance indexes and measures the legacy queries
 *    (OFFSET + COUNT(*) paging, correlated-subquery report).
 * 2. AFTER: rebuilds the indexes and measures the new queries (keyset paging,
 *    single-pass report), then the HTTP endpoints with and without Redis.
 *
 * Every query is the exact SQL the API sends (same builder functions). Writes
 * benchmarks/RESULTS.md, benchmarks/results.json and one EXPLAIN (ANALYZE,
 * BUFFERS) plan per case to benchmarks/explain/.
 */
import autocannon from 'autocannon';
import { spawn, type ChildProcess } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import pg from 'pg';
import { encodeCursor, type OrderCursor } from '../src/common/cursor.js';
import { loadEnv } from '../src/config/env.js';
import {
  createOrderIndexes,
  dropOrderIndexes,
} from '../src/database/order-indexes.js';
import type { OrderFilters } from '../src/orders/orders.schemas.js';
import {
  legacyListOrdersSql,
  listOrdersSql,
  type SqlQuery,
} from '../src/orders/orders.sql.js';
import {
  dailyReportSql,
  legacyDailyReportSql,
} from '../src/reports/reports.sql.js';

const env = loadEnv();
const OUT = path.resolve(import.meta.dirname, '../benchmarks');
const HTTP_SECONDS = Number(process.env.BENCH_DURATION ?? 10);
const HTTP_CONNECTIONS = Number(process.env.BENCH_CONNECTIONS ?? 20);
const PAGE = 20;

const db = new pg.Client({ connectionString: env.DATABASE_URL });

// ---------------------------------------------------------------- measuring

interface DbResult {
  id: string;
  label: string;
  phase: 'before' | 'after';
  runs: number;
  medianMs: number;
  minMs: number;
  maxMs: number;
}
interface HttpResult {
  label: string;
  path: string;
  phase: 'before' | 'after';
  requestsPerSec: number;
  p50Ms: number;
  p99Ms: number;
  errors: number;
}

const dbResults: DbResult[] = [];
let redisP50 = 0;
let reportRange = '';
const httpResults: HttpResult[] = [];

const median = (xs: number[]) => {
  const s = [...xs].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
};
const round = (n: number) =>
  n >= 100 ? Math.round(n) : Math.round(n * 100) / 100;

/** One or more statements that together answer one API request. */
async function measure(
  phase: DbResult['phase'],
  id: string,
  label: string,
  queries: SqlQuery[],
  runs: number,
) {
  // Plan first: it doubles as the warm-up run that loads shared_buffers.
  const plans: string[] = [];
  for (const q of queries) {
    const { rows } = await db.query<{ 'QUERY PLAN': string }>(
      `EXPLAIN (ANALYZE, BUFFERS, SETTINGS) ${q.text}`,
      q.values,
    );
    plans.push(
      `-- ${q.text.replace(/\s+/g, ' ').trim()}\n-- params: ${JSON.stringify(q.values)}\n\n${rows.map((r) => r['QUERY PLAN']).join('\n')}`,
    );
  }
  await writeFile(
    path.join(OUT, 'explain', `${phase}-${id}.txt`),
    plans.join('\n\n') + '\n',
  );

  const times: number[] = [];
  for (let i = 0; i < runs; i++) {
    const t = performance.now();
    for (const q of queries) await db.query(q.text, q.values);
    times.push(performance.now() - t);
  }
  const result = {
    id,
    label,
    phase,
    runs,
    medianMs: round(median(times)),
    minMs: round(Math.min(...times)),
    maxMs: round(Math.max(...times)),
  };
  dbResults.push(result);
  console.log(
    `  [db]   ${phase.padEnd(6)} ${label.padEnd(58)} median ${result.medianMs} ms`,
  );
}

async function load(
  phase: HttpResult['phase'],
  label: string,
  baseUrl: string,
  urlPath: string,
  headers: Record<string, string> = {},
) {
  const r = await autocannon({
    url: baseUrl + urlPath,
    connections: HTTP_CONNECTIONS,
    duration: HTTP_SECONDS,
    headers,
  });
  const result: HttpResult = {
    label,
    path: urlPath,
    phase,
    requestsPerSec: Math.round(r.requests.average),
    p50Ms: r.latency.p50,
    p99Ms: r.latency.p99,
    errors: r.errors + r.non2xx,
  };
  httpResults.push(result);
  console.log(
    `  [http] ${phase.padEnd(6)} ${label.padEnd(58)} ${result.requestsPerSec} req/s, p50 ${result.p50Ms} ms`,
  );
}

// --------------------------------------------------------------- app process

async function startApi(): Promise<{ url: string; child?: ChildProcess }> {
  if (process.env.BENCH_API_URL) return { url: process.env.BENCH_API_URL };
  const port = 3100;
  const child = spawn(process.execPath, ['dist/main.js'], {
    env: {
      ...process.env,
      PORT: String(port),
      NODE_ENV: 'production',
      DB_RUN_MIGRATIONS: 'false',
    },
    stdio: ['ignore', 'ignore', 'inherit'],
  });
  const url = `http://127.0.0.1:${port}`;
  for (let i = 0; i < 100; i++) {
    try {
      if ((await fetch(`${url}/ready`)).ok) return { url, child };
    } catch {
      // not up yet
    }
    await new Promise((r) => setTimeout(r, 200));
  }
  child.kill();
  throw new Error('API did not become ready; run `npm run build` first');
}

// ---------------------------------------------------------------------- main

await mkdir(path.join(OUT, 'explain'), { recursive: true });
await db.connect();
const api = await startApi();

try {
  const [{ count }] = (
    await db.query<{ count: number }>(
      'SELECT count(*)::int AS count FROM orders',
    )
  ).rows;
  if (count < 100_000)
    throw new Error(`only ${count} orders; run \`npm run seed\` first`);

  const tz = env.REPORT_TIMEZONE;
  const [range] = (
    await db.query<{ from: string; to: string }>(
      `SELECT (min(created_at) AT TIME ZONE $1)::date::text AS from,
              (max(created_at) AT TIME ZONE $1)::date::text AS to FROM orders`,
      [tz],
    )
  ).rows;
  // The biggest customer: the slowest page to filter for without an index.
  const [{ customer_id: bigCustomer }] = (
    await db.query<{ customer_id: number }>(
      'SELECT customer_id FROM orders GROUP BY 1 ORDER BY count(*) DESC LIMIT 1',
    )
  ).rows;
  const deepOffset = Math.floor(count / 2);
  const [deep] = (
    await db.query<{ created_at: Date; id: string }>(
      'SELECT created_at, id::text FROM orders ORDER BY created_at DESC, id DESC OFFSET $1 LIMIT 1',
      [deepOffset - 1],
    )
  ).rows;
  const deepCursor: OrderCursor = { createdAt: deep.created_at, id: deep.id };

  const listCases: Array<{
    id: string;
    label: string;
    filters: OrderFilters;
    offset?: number;
    cursor?: OrderCursor;
  }> = [
    {
      id: 'list-first-page',
      label: 'Orders: first page, no filter',
      filters: {},
    },
    {
      id: 'list-status',
      label: 'Orders: status=printing, first page',
      filters: { status: ['printing'] },
    },
    {
      id: 'list-customer',
      label: `Orders: customerId=${bigCustomer}, first page`,
      filters: { customerId: bigCustomer },
    },
    {
      id: 'list-deep-page',
      label: `Orders: page at row ${deepOffset.toLocaleString('en-US')}`,
      filters: {},
      offset: deepOffset,
      cursor: deepCursor,
    },
  ];
  const reportLabel = `Daily report: ${range.from} → ${range.to}`;
  reportRange = `${range.from} → ${range.to}, Asia/Jakarta days`;

  // ------------------------------------------------------------- BEFORE
  console.log(
    `\nBEFORE: no secondary indexes, legacy SQL (${count.toLocaleString('en-US')} orders)`,
  );
  await dropOrderIndexes((sql) => db.query(sql));
  await db.query('ANALYZE orders');

  for (const c of listCases) {
    const page = Math.floor((c.offset ?? 0) / PAGE) + 1;
    const { list, count: countSql } = legacyListOrdersSql(
      c.filters,
      page,
      PAGE,
    );
    await measure('before', c.id, c.label, [list, countSql], 10);
  }
  await measure(
    'before',
    'report-legacy',
    `${reportLabel} (correlated subqueries)`,
    [legacyDailyReportSql(range.from, range.to, tz)],
    3,
  );
  await measure(
    'before',
    'report-rewritten',
    `${reportLabel} (single GROUP BY, no index)`,
    [dailyReportSql(range.from, range.to, tz)],
    10,
  );

  await load(
    'before',
    'GET /v1/orders/legacy (OFFSET + COUNT)',
    api.url,
    '/v1/orders/legacy?status=printing&page=1',
  );

  // -------------------------------------------------------------- AFTER
  console.log(
    '\nAFTER: composite + covering indexes, keyset pagination, single-pass report',
  );
  await createOrderIndexes((sql) => db.query(sql));
  await db.query('VACUUM ANALYZE orders');

  for (const c of listCases)
    await measure(
      'after',
      c.id,
      c.label,
      [listOrdersSql(c.filters, PAGE, c.cursor)],
      50,
    );
  await measure(
    'after',
    'report-legacy',
    `${reportLabel} (correlated subqueries + indexes)`,
    [legacyDailyReportSql(range.from, range.to, tz)],
    3,
  );
  await measure(
    'after',
    'report-rewritten',
    `${reportLabel} (single GROUP BY + covering index)`,
    [dailyReportSql(range.from, range.to, tz)],
    20,
  );

  const report = `/v1/reports/daily-production?from=${range.from}&to=${range.to}`;
  await load(
    'after',
    'GET /v1/orders (keyset)',
    api.url,
    '/v1/orders?status=printing&limit=20',
  );
  await load(
    'after',
    `GET /v1/orders (keyset, cursor at row ${deepOffset.toLocaleString('en-US')})`,
    api.url,
    `/v1/orders?limit=20&cursor=${encodeCursor(deepCursor)}`,
  );
  await load(
    'after',
    'GET /v1/reports/daily-production (Postgres, no cache)',
    api.url,
    report,
    { 'cache-control': 'no-cache' },
  );
  await fetch(api.url + report); // prime Redis
  await load(
    'after',
    'GET /v1/reports/daily-production (Redis hit)',
    api.url,
    report,
  );

  // Single-client latency of a cached report, the number a user feels.
  const latencies: number[] = [];
  for (let i = 0; i < 200; i++) {
    const t = performance.now();
    const res = await fetch(api.url + report);
    await res.arrayBuffer();
    if (res.headers.get('x-cache') !== 'HIT')
      throw new Error('expected a cache hit');
    latencies.push(performance.now() - t);
  }
  redisP50 = round(median(latencies));

  // ------------------------------------------------------------ results
  const [{ version }] = (
    await db.query<{ version: string }>(
      "SELECT current_setting('server_version') AS version",
    )
  ).rows;
  const machine = {
    cpu: os.cpus()[0]?.model.trim(),
    cores: os.cpus().length,
    memoryGb: Math.round(os.totalmem() / 1024 ** 3),
    os: `${os.type()} ${os.release()}`,
    node: process.version,
    postgres: version,
    orders: count,
    date: new Date().toISOString().slice(0, 10),
  };
  await writeFile(
    path.join(OUT, 'results.json'),
    JSON.stringify(
      {
        machine,
        db: dbResults,
        http: httpResults,
        cachedReportP50Ms: redisP50,
      },
      null,
      2,
    ) + '\n',
  );
  await writeFile(path.join(OUT, 'RESULTS.md'), renderMarkdown(machine));
  console.log(`\nwrote ${path.relative(process.cwd(), OUT)}/RESULTS.md`);
} finally {
  // Never leave the database without its indexes.
  await createOrderIndexes((sql) => db.query(sql)).catch(() => undefined);
  await db.end();
  api.child?.kill();
}

function renderMarkdown(machine: {
  orders: number;
  [key: string]: string | number | undefined;
}): string {
  const fmt = (ms: number) =>
    ms >= 1000 ? `${(ms / 1000).toFixed(2)} s` : `${ms} ms`;
  const get = (phase: string, id: string) =>
    dbResults.find((r) => r.phase === phase && r.id === id)!;
  const times = (n: number) =>
    `${n < 10 ? n.toFixed(1) : Math.round(n).toLocaleString('en-US')}×`;

  const listRows = dbResults
    .filter((r) => r.phase === 'after' && r.id.startsWith('list-'))
    .map((a) => {
      const b = get('before', a.id);
      return `| ${a.label} | ${fmt(b.medianMs)} | ${fmt(a.medianMs)} | **${times(b.medianMs / a.medianMs)}** |`;
    });

  const legacy = get('before', 'report-legacy').medianMs;
  const steps: Array<[string, number]> = [
    ['1. Original: correlated subqueries, no indexes', legacy],
    [
      '2. Add indexes only (query unchanged)',
      get('after', 'report-legacy').medianMs,
    ],
    [
      '3. Rewrite as one GROUP BY, no indexes',
      get('before', 'report-rewritten').medianMs,
    ],
    [
      '4. Rewrite + indexes + extended statistics',
      get('after', 'report-rewritten').medianMs,
    ],
    ['5. Served from Redis (HTTP round trip, p50)', redisP50],
  ];
  const stepRows = steps.map(
    ([label, ms]) => `| ${label} | ${fmt(ms)} | ${times(legacy / ms)} |`,
  );

  const httpRows = httpResults.map(
    (r) =>
      `| ${r.phase} | ${r.label} | ${r.requestsPerSec.toLocaleString('en-US')} | ${r.p50Ms} ms | ${r.p99Ms} ms | ${r.errors} |`,
  );

  return `# Benchmark results

Generated by \`npm run bench\` on ${machine.date}. Raw numbers: [results.json](results.json). Query plans: [explain/](explain/).

${machine.orders.toLocaleString('en-US')} orders · PostgreSQL ${machine.postgres} · Node ${machine.node} · ${machine.cpu} (${machine.cores} threads, ${machine.memoryGb} GB) · ${machine.os}

All database timings are the median of several runs with a warm cache.

## Daily production report, step by step (${reportRange})

| Step | Time | vs. original |
| --- | ---: | ---: |
${stepRows.join('\n')}

## Orders list: one page of ${PAGE}

| Query | Before | After | Speed-up |
| --- | ---: | ---: | ---: |
${listRows.join('\n')}

Before: no secondary indexes, \`LIMIT/OFFSET\` plus \`COUNT(*)\` on every request.
After: composite indexes, keyset pagination (\`WHERE (created_at, id) < cursor\`), no count.

## HTTP: ${HTTP_CONNECTIONS} connections for ${HTTP_SECONDS}s (autocannon)

| Phase | Endpoint | Req/s | p50 | p99 | Errors |
| --- | --- | ---: | ---: | ---: | ---: |
${httpRows.join('\n')}
`;
}
