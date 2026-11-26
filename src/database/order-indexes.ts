/**
 * The tuning behind the "after" numbers in the README. It lives in one place
 * so the migration, the seeder (which drops it for a faster bulk load) and the
 * benchmark (which drops it to measure "before") all agree.
 *
 * Every list query sorts by (created_at DESC, id DESC) so keyset pagination is
 * stable. Each index ends with those two columns, after the equality filter it
 * serves, so Postgres reads a page straight off the index with no sort.
 */
export const ORDER_TUNING: ReadonlyArray<{
  name: string;
  create: string;
  drop: string;
}> = [
  {
    // Default listing and date-range filters. INCLUDE lets the daily report
    // read only the index when the range is narrow enough to use it.
    name: 'idx_orders_created_at_id',
    create: `CREATE INDEX IF NOT EXISTS idx_orders_created_at_id
               ON orders (created_at DESC, id DESC)
               INCLUDE (status, quantity, total_amount)`,
    drop: 'DROP INDEX IF EXISTS idx_orders_created_at_id',
  },
  {
    name: 'idx_orders_status_created_at_id',
    create: `CREATE INDEX IF NOT EXISTS idx_orders_status_created_at_id
               ON orders (status, created_at DESC, id DESC)`,
    drop: 'DROP INDEX IF EXISTS idx_orders_status_created_at_id',
  },
  {
    // Also backs the customer_id foreign key, which Postgres does not index on its own.
    name: 'idx_orders_customer_created_at_id',
    create: `CREATE INDEX IF NOT EXISTS idx_orders_customer_created_at_id
               ON orders (customer_id, created_at DESC, id DESC)`,
    drop: 'DROP INDEX IF EXISTS idx_orders_customer_created_at_id',
  },
  {
    name: 'idx_orders_line_created_at_id',
    create: `CREATE INDEX IF NOT EXISTS idx_orders_line_created_at_id
               ON orders (production_line, created_at DESC, id DESC)`,
    drop: 'DROP INDEX IF EXISTS idx_orders_line_created_at_id',
  },
  {
    // Without this, Postgres has no statistics for the report's GROUP BY
    // expression and guesses one group per row (1,000,000 instead of ~126).
    // That bad guess rules out a parallel aggregate; with it the report runs
    // on 3 cores and takes less than half the time. The time zone must match
    // REPORT_TIMEZONE.
    name: 'stx_orders_report_day_status',
    create: `CREATE STATISTICS IF NOT EXISTS stx_orders_report_day_status
               ON ((created_at AT TIME ZONE 'Asia/Jakarta')::date), status
               FROM orders`,
    drop: 'DROP STATISTICS IF EXISTS stx_orders_report_day_status',
  },
];

type Exec = (sql: string) => Promise<unknown>;

/** Run ANALYZE orders afterwards so the planner sees the new statistics. */
export async function createOrderIndexes(exec: Exec): Promise<void> {
  for (const item of ORDER_TUNING) await exec(item.create);
}

export async function dropOrderIndexes(exec: Exec): Promise<void> {
  for (const item of ORDER_TUNING) await exec(item.drop);
}
