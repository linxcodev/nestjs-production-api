import request from 'supertest';
import { createTestContext, type TestContext } from './app.js';

interface OrderBody {
  id: string;
  status: string;
  createdAt: string;
  productionLine: number;
  customer: { id: number };
}
interface PageBody {
  data: OrderBody[];
  pageInfo: { limit: number; hasNextPage: boolean; nextCursor: string | null };
}

describe('Orders (e2e)', () => {
  let ctx: TestContext;
  const http = () => request(ctx.app.getHttpServer());

  /** Follows nextCursor to the end and returns every id, in order. */
  async function walk(query: Record<string, string | number>) {
    const ids: string[] = [];
    let cursor: string | null = null;
    do {
      const res = await http()
        .get('/v1/orders')
        .query({ ...query, ...(cursor ? { cursor } : {}) })
        .expect(200);
      const body = res.body as PageBody;
      ids.push(...body.data.map((o) => o.id));
      cursor = body.pageInfo.nextCursor;
    } while (cursor);
    return ids;
  }

  async function expectedIds(where: string, values: unknown[] = []) {
    const { rows } = await ctx.db.query<{ id: string }>(
      `SELECT id::text FROM orders o ${where} ORDER BY created_at DESC, id DESC`,
      values,
    );
    return rows.map((r) => r.id);
  }

  beforeAll(async () => {
    ctx = await createTestContext();
  });
  afterAll(() => ctx.close());

  describe('GET /v1/orders', () => {
    it('returns the newest orders first with customer and product joined', async () => {
      const res = await http().get('/v1/orders').expect(200);
      const body = res.body as PageBody;

      expect(body.data).toHaveLength(20);
      expect(body.pageInfo).toMatchObject({ limit: 20, hasNextPage: true });
      expect(body.data.map((o) => o.id)).toEqual(
        (await expectedIds('')).slice(0, 20),
      );
      expect(body.data[0]).toMatchObject({
        orderNo: expect.stringMatching(/^ORD-\d{9}$/),
        totalAmount: expect.stringMatching(/^\d+\.\d{2}$/),
        customer: { id: expect.any(Number), name: expect.any(String) },
        product: {
          id: expect.any(Number),
          sku: expect.any(String),
          name: expect.any(String),
        },
      });
    });

    it('walks every page with no duplicates or gaps', async () => {
      const ids = await walk({ status: 'printing', limit: 37 });
      expect(new Set(ids).size).toBe(ids.length);
      expect(ids).toEqual(await expectedIds("WHERE status = 'printing'"));
    });

    it('combines filters with AND', async () => {
      const query = {
        customerId: 1,
        productionLine: 3,
        createdFrom: '2026-11-01T00:00:00+07:00',
        createdTo: '2026-11-15T00:00:00+07:00',
        limit: 100,
      };
      const ids = await walk(query);
      expect(ids.length).toBeGreaterThan(0);
      expect(ids).toEqual(
        await expectedIds(
          'WHERE customer_id = 1 AND production_line = 3 AND created_at >= $1 AND created_at < $2',
          [query.createdFrom, query.createdTo],
        ),
      );
    });

    it('accepts several statuses, comma-separated or repeated', async () => {
      const expected = await expectedIds(
        "WHERE status IN ('pending', 'packed')",
      );
      expect(await walk({ status: 'pending,packed', limit: 100 })).toEqual(
        expected,
      );

      const res = await http()
        .get('/v1/orders?status=pending&status=packed&limit=5')
        .expect(200);
      expect((res.body as PageBody).data.map((o) => o.id)).toEqual(
        expected.slice(0, 5),
      );
    });

    it('does not repeat rows on the next page when new orders arrive mid-scroll', async () => {
      const first = (await http().get('/v1/orders?limit=10').expect(200))
        .body as PageBody;

      // An order newer than everything: with OFFSET it would push the last
      // row of page 1 onto page 2.
      await ctx.db.query(
        `INSERT INTO orders (order_no, customer_id, product_id, status, production_line, quantity, total_amount, created_at)
         VALUES ('ORD-NEW-1', 1, 1, 'pending', 1, 1, 1000, '2026-11-21T00:00:00Z')`,
      );
      try {
        const second = (
          await http()
            .get('/v1/orders')
            .query({ limit: 10, cursor: first.pageInfo.nextCursor })
            .expect(200)
        ).body as PageBody;
        const all = await expectedIds("WHERE order_no <> 'ORD-NEW-1'");
        expect(second.data.map((o) => o.id)).toEqual(all.slice(10, 20));
      } finally {
        await ctx.db.query("DELETE FROM orders WHERE order_no = 'ORD-NEW-1'");
      }
    });

    it('marks the last page', async () => {
      const ids = await expectedIds(
        "WHERE status = 'cancelled' AND customer_id = 1",
      );
      const res = await http()
        .get('/v1/orders')
        .query({ status: 'cancelled', customerId: 1, limit: 100 })
        .expect(200);
      expect((res.body as PageBody).pageInfo).toEqual({
        limit: 100,
        hasNextPage: false,
        nextCursor: null,
      });
      expect((res.body as PageBody).data).toHaveLength(ids.length);
    });

    it.each([
      ['an unknown status', { status: 'lost' }],
      ['a limit above 100', { limit: 101 }],
      ['a production line out of range', { productionLine: 9 }],
      ['a malformed date', { createdFrom: 'yesterday' }],
      ['a tampered cursor', { cursor: 'eyJub3QiOiJhIGN1cnNvciJ9' }],
    ])('rejects %s with 400', async (_, query) => {
      const res = await http().get('/v1/orders').query(query).expect(400);
      expect(res.body.message).toBeDefined();
    });
  });

  describe('GET /v1/orders/legacy', () => {
    it('returns the same rows as the cursor endpoint, plus a total', async () => {
      const res = await http()
        .get('/v1/orders/legacy?status=packed&page=2&pageSize=10')
        .expect(200);
      const expected = await expectedIds("WHERE status = 'packed'");
      expect(res.body.data.map((o: OrderBody) => o.id)).toEqual(
        expected.slice(10, 20),
      );
      expect(res.body.pageInfo).toMatchObject({
        page: 2,
        pageSize: 10,
        total: expected.length,
      });
    });
  });

  describe('GET /v1/orders/:id', () => {
    it('returns one order', async () => {
      const res = await http().get('/v1/orders/42').expect(200);
      expect(res.body).toMatchObject({ id: '42', orderNo: 'ORD-000000042' });
    });

    it('404s for an unknown id and 400s for a non-numeric one', async () => {
      await http().get('/v1/orders/999999999').expect(404);
      await http().get('/v1/orders/abc').expect(400);
    });
  });

  describe('PATCH /v1/orders/:id/status', () => {
    async function orderIn(status: string) {
      const { rows } = await ctx.db.query<{ id: string }>(
        'SELECT id::text FROM orders WHERE status = $1 ORDER BY id LIMIT 1',
        [status],
      );
      return rows[0].id;
    }

    it('moves an order forward', async () => {
      const id = await orderIn('pending');
      const res = await http()
        .patch(`/v1/orders/${id}/status`)
        .send({ status: 'printing' })
        .expect(200);
      expect(res.body).toMatchObject({ id, status: 'printing' });
      expect(new Date(res.body.updatedAt).getTime()).toBeGreaterThan(
        new Date(res.body.createdAt).getTime(),
      );
    });

    it('409s on a transition the floor does not allow', async () => {
      const id = await orderIn('printing');
      const res = await http()
        .patch(`/v1/orders/${id}/status`)
        .send({ status: 'shipped' })
        .expect(409);
      expect(res.body.message).toBe(
        `order ${id} cannot move from printing to shipped`,
      );
    });

    it('lets exactly one of two concurrent updates win', async () => {
      const id = await orderIn('packed');
      const results = await Promise.all([
        http().patch(`/v1/orders/${id}/status`).send({ status: 'shipped' }),
        http().patch(`/v1/orders/${id}/status`).send({ status: 'shipped' }),
      ]);
      expect(results.map((r) => r.status).sort((a, b) => a - b)).toEqual([
        200, 409,
      ]);
    });

    it('404s for an unknown order and 400s for a bad body', async () => {
      await http()
        .patch('/v1/orders/999999999/status')
        .send({ status: 'printing' })
        .expect(404);
      await http()
        .patch('/v1/orders/1/status')
        .send({ status: 'teleported' })
        .expect(400);
      await http()
        .patch('/v1/orders/1/status')
        .send({ status: 'printing', quantity: 5 })
        .expect(400);
    });
  });
});
