import type { ClientBase } from 'pg';
import { createOrderIndexes, dropOrderIndexes } from './order-indexes.js';

export interface SeedOptions {
  orders: number;
  customers: number;
  products: number;
  /** Orders are spread evenly over this many days, ending at `end`. */
  days: number;
  end: Date;
  batchSize: number;
  /** Same seed, same data: random() is seeded per session. */
  randomSeed: number;
  log?: (message: string) => void;
}

export const DEFAULT_SEED: SeedOptions = {
  // 1M orders over 20 days is ~50k orders/day, the volume of the real system.
  orders: 1_000_000,
  customers: 20_000,
  products: 50,
  days: 20,
  end: new Date(),
  batchSize: 100_000,
  randomSeed: 0.42,
};

/**
 * Generates the data inside Postgres with generate_series, so a million rows
 * take seconds instead of a million round-trips from Node.
 */
export async function seedDatabase(
  client: ClientBase,
  options: SeedOptions,
): Promise<void> {
  const log = options.log ?? (() => {});
  const started = Date.now();

  await client.query('SELECT setseed($1)', [options.randomSeed]);
  await client.query(
    'TRUNCATE orders, customers, products RESTART IDENTITY CASCADE',
  );

  await client.query(
    `INSERT INTO products (sku, name, card_type, unit_price)
     SELECT 'SKU-' || lpad(g::text, 4, '0'),
            initcap(t.card_type) || ' card #' || g,
            t.card_type,
            round((2500 + random() * 47500)::numeric, -2)
     FROM generate_series(1, $1::int) g
     CROSS JOIN LATERAL (
       SELECT (ARRAY['pvc', 'id', 'rfid', 'member', 'student'])[1 + g % 5] AS card_type
     ) t`,
    [options.products],
  );

  await client.query(
    `INSERT INTO customers (name, city)
     SELECT 'Customer ' || g,
            (ARRAY['Jakarta', 'Bandung', 'Surabaya', 'Semarang', 'Tegal',
                   'Medan', 'Makassar', 'Denpasar'])[1 + floor(random() * 8)::int]
     FROM generate_series(1, $1::int) g`,
    [options.customers],
  );
  log(`products: ${options.products}, customers: ${options.customers}`);

  // Bulk loads are much faster without secondary indexes; rebuild them after.
  await dropOrderIndexes((sql) => client.query(sql));

  const start = new Date(options.end.getTime() - options.days * 86_400_000);
  for (let from = 1; from <= options.orders; from += options.batchSize) {
    const to = Math.min(from + options.batchSize - 1, options.orders);
    await client.query(
      `WITH src AS (
         SELECT g,
                -- Skewed: low ids are the big corporate customers.
                1 + floor(power(random(), 2) * $4::int)::int          AS customer_id,
                1 + floor(random() * $5::int)::int                    AS product_id,
                1 + floor(random() * 8)::int                          AS production_line,
                (ARRAY[1, 1, 2, 5, 10, 25, 50, 100, 250, 500])[1 + floor(random() * 10)::int] AS quantity,
                -- Increases with g, like a real identity column, plus jitter.
                date_trunc('milliseconds',
                  $6::timestamptz + ((g - 1 + random()) / $3::int) * ($7::int * interval '1 day')
                ) AS created_at,
                random() AS r
         FROM generate_series($1::int, $2::int) g
       )
       INSERT INTO orders (order_no, customer_id, product_id, status, production_line,
                           quantity, total_amount, created_at, updated_at)
       SELECT 'ORD-' || lpad(g::text, 9, '0'),
              customer_id, product_id,
              CASE
                -- Older orders have left the floor.
                WHEN created_at < $8::timestamptz - interval '3 days'
                  THEN CASE WHEN r < 0.04 THEN 'cancelled' ELSE 'shipped' END
                WHEN r < 0.20 THEN 'pending'
                WHEN r < 0.45 THEN 'printing'
                WHEN r < 0.60 THEN 'quality_check'
                WHEN r < 0.75 THEN 'packed'
                WHEN r < 0.97 THEN 'shipped'
                ELSE 'cancelled'
              END,
              production_line, quantity, p.unit_price * quantity, created_at, created_at
       FROM src
       JOIN products p ON p.id = src.product_id
       ORDER BY g`,
      [
        from,
        to,
        options.orders,
        options.customers,
        options.products,
        start.toISOString(),
        options.days,
        options.end.toISOString(),
      ],
    );
    log(
      `orders: ${to.toLocaleString('en-US')} / ${options.orders.toLocaleString('en-US')}`,
    );
  }

  log('building indexes');
  await createOrderIndexes((sql) => client.query(sql));
  // VACUUM sets the visibility map, which index-only scans depend on.
  await client.query('VACUUM ANALYZE customers, products, orders');
  log(`done in ${((Date.now() - started) / 1000).toFixed(1)}s`);
}
