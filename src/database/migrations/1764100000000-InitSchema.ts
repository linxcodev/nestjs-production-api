import type { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * The schema as it looked "before": primary keys and unique constraints only.
 * This is the state the slow numbers in the README were measured on.
 */
export class InitSchema1764100000000 implements MigrationInterface {
  name = 'InitSchema1764100000000';

  async up(q: QueryRunner): Promise<void> {
    await q.query(`
      CREATE TABLE customers (
        id    serial PRIMARY KEY,
        name  text NOT NULL,
        city  text NOT NULL
      )`);

    await q.query(`
      CREATE TABLE products (
        id          serial PRIMARY KEY,
        sku         text NOT NULL UNIQUE,
        name        text NOT NULL,
        card_type   text NOT NULL,
        unit_price  numeric(12, 2) NOT NULL CHECK (unit_price >= 0)
      )`);

    // timestamptz(3): millisecond precision, so a JS Date in a cursor
    // round-trips to exactly the stored value.
    await q.query(`
      CREATE TABLE orders (
        id               bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
        order_no         text NOT NULL UNIQUE,
        customer_id      int NOT NULL REFERENCES customers (id),
        product_id       int NOT NULL REFERENCES products (id),
        status           text NOT NULL CHECK (status IN
                           ('pending', 'printing', 'quality_check', 'packed', 'shipped', 'cancelled')),
        production_line  smallint NOT NULL CHECK (production_line BETWEEN 1 AND 8),
        quantity         int NOT NULL CHECK (quantity > 0),
        total_amount     numeric(14, 2) NOT NULL CHECK (total_amount >= 0),
        created_at       timestamptz(3) NOT NULL DEFAULT now(),
        updated_at       timestamptz(3) NOT NULL DEFAULT now()
      )`);
  }

  async down(q: QueryRunner): Promise<void> {
    await q.query('DROP TABLE orders');
    await q.query('DROP TABLE products');
    await q.query('DROP TABLE customers');
  }
}
