import type { OrderCursor } from '../common/cursor.js';
import type { OrderFilters } from './orders.schemas.js';

/**
 * Hand-written SQL for the hot path. Kept as pure functions so the benchmark
 * runs EXPLAIN ANALYZE on exactly the statements the API sends.
 */
export interface SqlQuery {
  text: string;
  values: unknown[];
}

const SELECT_ORDER = `
  SELECT o.id::text         AS id,
         o.order_no,
         o.status,
         o.production_line,
         o.quantity,
         o.total_amount::text AS total_amount,
         o.created_at,
         o.updated_at,
         c.id               AS customer_id,
         c.name             AS customer_name,
         p.id               AS product_id,
         p.sku              AS product_sku,
         p.name             AS product_name
  FROM orders o
  JOIN customers c ON c.id = o.customer_id
  JOIN products  p ON p.id = o.product_id`;

function whereClause(filters: OrderFilters, values: unknown[]): string[] {
  const where: string[] = [];
  const param = (value: unknown) => {
    values.push(value);
    return `$${values.length}`;
  };

  if (filters.status?.length === 1)
    where.push(`o.status = ${param(filters.status[0])}`);
  else if (filters.status?.length)
    where.push(`o.status = ANY(${param(filters.status)}::text[])`);
  if (filters.customerId !== undefined)
    where.push(`o.customer_id = ${param(filters.customerId)}`);
  if (filters.productionLine !== undefined)
    where.push(`o.production_line = ${param(filters.productionLine)}`);
  if (filters.createdFrom)
    where.push(`o.created_at >= ${param(filters.createdFrom)}`);
  if (filters.createdTo)
    where.push(`o.created_at < ${param(filters.createdTo)}`);
  return where;
}

const render = (where: string[]) =>
  where.length ? `WHERE ${where.join(' AND ')}` : '';

/**
 * Keyset ("seek") pagination: WHERE (created_at, id) < (last row) instead of
 * OFFSET. Page 50,000 costs the same as page 1, and rows inserted while a
 * client pages through never shift results into duplicates or gaps.
 * Fetches limit + 1 rows; the extra one only says whether there's a next page.
 */
export function listOrdersSql(
  filters: OrderFilters,
  limit: number,
  cursor?: OrderCursor,
): SqlQuery {
  const values: unknown[] = [];
  const where = whereClause(filters, values);
  if (cursor) {
    values.push(cursor.createdAt, cursor.id);
    where.push(
      `(o.created_at, o.id) < ($${values.length - 1}, $${values.length}::bigint)`,
    );
  }
  values.push(limit + 1);
  return {
    text: `${SELECT_ORDER}
      ${render(where)}
      ORDER BY o.created_at DESC, o.id DESC
      LIMIT $${values.length}`,
    values,
  };
}

/** The "before": OFFSET paging plus an exact COUNT(*) on every request. */
export function legacyListOrdersSql(
  filters: OrderFilters,
  page: number,
  pageSize: number,
): { list: SqlQuery; count: SqlQuery } {
  const values: unknown[] = [];
  const where = render(whereClause(filters, values));
  return {
    list: {
      text: `${SELECT_ORDER}
        ${where}
        ORDER BY o.created_at DESC, o.id DESC
        LIMIT $${values.length + 1} OFFSET $${values.length + 2}`,
      values: [...values, pageSize, (page - 1) * pageSize],
    },
    count: {
      text: `SELECT count(*)::int AS total FROM orders o ${where}`,
      values,
    },
  };
}

export function orderByIdSql(id: string): SqlQuery {
  return { text: `${SELECT_ORDER} WHERE o.id = $1`, values: [id] };
}
