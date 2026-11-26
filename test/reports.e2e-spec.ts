import request from 'supertest';
import { createTestContext, type TestContext } from './app.js';
import { FULL_RANGE } from './fixtures.js';

interface Row {
  day: string;
  status: string;
  orders: number;
  cards: number;
  revenue: string;
}

describe('Daily production report (e2e)', () => {
  let ctx: TestContext;
  const http = () => request(ctx.app.getHttpServer());
  const report = (query: Record<string, string> = FULL_RANGE) =>
    http().get('/v1/reports/daily-production').query(query);

  beforeAll(async () => {
    ctx = await createTestContext();
  });
  afterAll(() => ctx.close());
  beforeEach(() => ctx.redis.flushdb());

  it('the optimized query returns exactly what the legacy one does', async () => {
    const legacy = await report({ ...FULL_RANGE, strategy: 'legacy' }).expect(
      200,
    );
    const optimized = await report().expect(200);

    expect(optimized.body.rows).toEqual(legacy.body.rows);
    expect(optimized.body.rows).toHaveLength(21 * 6);

    const { rows } = await ctx.db.query<{ n: number }>(
      'SELECT count(*)::int AS n FROM orders',
    );
    expect(optimized.body.summary.orders).toBe(rows[0].n);
  });

  it('buckets orders by Asia/Jakarta day, not UTC', async () => {
    // 2026-11-10 17:30 UTC is 2026-11-11 00:30 in Jakarta.
    const { rows } = await ctx.db.query<{ status: string }>(
      `SELECT status FROM orders
       WHERE created_at >= '2026-11-10T17:00:00Z' AND created_at < '2026-11-11T17:00:00Z'`,
    );
    const res = await report({ from: '2026-11-11', to: '2026-11-11' }).expect(
      200,
    );
    expect(res.body.summary.orders).toBe(rows.length);
    expect(res.body.timezone).toBe('Asia/Jakarta');
  });

  it('serves the second request from Redis', async () => {
    const first = await report().expect(200);
    const second = await report().expect(200);

    expect(first.headers['x-cache']).toBe('MISS');
    expect(second.headers['x-cache']).toBe('HIT');
    expect(second.body.rows).toEqual(first.body.rows);
  });

  it('skips the cache for Cache-Control: no-cache and for the legacy strategy', async () => {
    await report().expect(200);
    const fresh = await report().set('Cache-Control', 'no-cache').expect(200);
    const legacy = await report({
      from: '2026-11-19',
      to: '2026-11-19',
      strategy: 'legacy',
    }).expect(200);

    expect(fresh.headers['x-cache']).toBe('BYPASS');
    expect(legacy.headers['x-cache']).toBe('BYPASS');
  });

  it('a status change invalidates the cached report', async () => {
    const { rows } = await ctx.db.query<{ id: string; day: string }>(
      `SELECT id::text, (created_at AT TIME ZONE 'Asia/Jakarta')::date::text AS day
       FROM orders WHERE status = 'quality_check' ORDER BY id LIMIT 1`,
    );
    const { id, day } = rows[0];
    const cell = (body: { rows: Row[] }, status: string) =>
      body.rows.find((r) => r.day === day && r.status === status)!.orders;

    const before = (await report().expect(200)).body;
    await http()
      .patch(`/v1/orders/${id}/status`)
      .send({ status: 'packed' })
      .expect(200);
    const after = await report().expect(200);

    expect(after.headers['x-cache']).toBe('MISS');
    expect(cell(after.body, 'quality_check')).toBe(
      cell(before, 'quality_check') - 1,
    );
    expect(cell(after.body, 'packed')).toBe(cell(before, 'packed') + 1);
  });

  it.each([
    ['from after to', { from: '2026-11-10', to: '2026-11-01' }],
    ['a range over 92 days', { from: '2026-01-01', to: '2026-11-01' }],
    ['a missing date', { from: '2026-11-01' }],
    ['an unknown strategy', { ...FULL_RANGE, strategy: 'magic' }],
  ])('rejects %s with 400', async (_, query) => {
    await report(query as Record<string, string>).expect(400);
  });
});

describe('Health (e2e)', () => {
  let ctx: TestContext;
  beforeAll(async () => {
    ctx = await createTestContext();
  });
  afterAll(() => ctx.close());

  it('is live and ready', async () => {
    await request(ctx.app.getHttpServer())
      .get('/health')
      .expect(200, { status: 'ok' });
    const ready = await request(ctx.app.getHttpServer())
      .get('/ready')
      .expect(200);
    expect(ready.body.info).toMatchObject({
      database: { status: 'up' },
      redis: { status: 'up' },
    });
  });
});
