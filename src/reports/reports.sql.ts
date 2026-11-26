import { ORDER_STATUSES } from '../orders/order-status.js';
import type { SqlQuery } from '../orders/orders.sql.js';

/**
 * Daily production report: orders, cards and revenue per day per status.
 *
 * BEFORE: the shape these reports usually start as. One correlated subquery
 * per cell, per metric. Every subquery wraps created_at in a function, so no
 * index can serve it and each one is a full scan of the orders table:
 * 21 days x 6 statuses x 3 metrics = 378 full scans of a million rows.
 */
export function legacyDailyReportSql(
  from: string,
  to: string,
  timezone: string,
): SqlQuery {
  const cell = (expr: string) => `(
      SELECT ${expr} FROM orders o
      WHERE (o.created_at AT TIME ZONE $3)::date = d::date
        AND o.status = s.status)`;
  return {
    text: `
      SELECT d::date::text AS day,
             s.status,
             ${cell('count(*)')}::int AS orders,
             ${cell('coalesce(sum(o.quantity), 0)')}::bigint AS cards,
             ${cell('coalesce(sum(o.total_amount), 0)')}::numeric(18, 2)::text AS revenue
      FROM generate_series($1::date, $2::date, interval '1 day') d
      CROSS JOIN unnest($4::text[]) WITH ORDINALITY s(status, ord)
      ORDER BY d, s.ord`,
    values: [from, to, timezone, ORDER_STATUSES],
  };
}

/**
 * AFTER: one pass over the rows in range.
 * - The date filter is a plain range on created_at (local midnight to local
 *   midnight), so for short ranges it can use idx_orders_created_at_id.
 * - It groups by the date itself and formats it as text only for the ~126
 *   result rows, not for every order.
 * - stx_orders_report_day_status gives the planner a real group count, so
 *   it chooses a parallel aggregate.
 * Empty cells are filled in by the service.
 */
export function dailyReportSql(
  from: string,
  to: string,
  timezone: string,
): SqlQuery {
  return {
    text: `
      SELECT day::text, status, orders, cards, revenue
      FROM (
        SELECT (o.created_at AT TIME ZONE $3)::date AS day,
               o.status,
               count(*)::int AS orders,
               sum(o.quantity)::bigint AS cards,
               sum(o.total_amount)::numeric(18, 2)::text AS revenue
        FROM orders o
        WHERE o.created_at >= ($1::date::timestamp AT TIME ZONE $3)
          AND o.created_at <  (($2::date + 1)::timestamp AT TIME ZONE $3)
        GROUP BY 1, 2
      ) cells`,
    values: [from, to, timezone],
  };
}
