import {
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource } from 'typeorm';
import { DAILY_REPORT_CACHE } from '../common/cache-namespaces.js';
import { decodeCursor, encodeCursor } from '../common/cursor.js';
import { CacheService } from '../redis/cache.service.js';
import { allowedSourceStatuses, type OrderStatus } from './order-status.js';
import type {
  LegacyListOrdersQuery,
  ListOrdersQuery,
} from './orders.schemas.js';
import {
  legacyListOrdersSql,
  listOrdersSql,
  orderByIdSql,
} from './orders.sql.js';

interface OrderRow {
  id: string;
  order_no: string;
  status: OrderStatus;
  production_line: number;
  quantity: number;
  total_amount: string;
  created_at: Date;
  updated_at: Date;
  customer_id: number;
  customer_name: string;
  product_id: number;
  product_sku: string;
  product_name: string;
}

export interface OrderView {
  id: string;
  orderNo: string;
  status: OrderStatus;
  productionLine: number;
  quantity: number;
  totalAmount: string;
  createdAt: Date;
  updatedAt: Date;
  customer: { id: number; name: string };
  product: { id: number; sku: string; name: string };
}

const toView = (row: OrderRow): OrderView => ({
  id: row.id,
  orderNo: row.order_no,
  status: row.status,
  productionLine: row.production_line,
  quantity: row.quantity,
  totalAmount: row.total_amount,
  createdAt: row.created_at,
  updatedAt: row.updated_at,
  customer: { id: row.customer_id, name: row.customer_name },
  product: { id: row.product_id, sku: row.product_sku, name: row.product_name },
});

@Injectable()
export class OrdersService {
  constructor(
    @InjectDataSource() private readonly db: DataSource,
    private readonly cache: CacheService,
  ) {}

  async list(query: ListOrdersQuery) {
    const { limit, cursor, ...filters } = query;
    const sql = listOrdersSql(
      filters,
      limit,
      cursor ? decodeCursor(cursor) : undefined,
    );
    const rows: OrderRow[] = await this.db.query(sql.text, sql.values);

    const hasNextPage = rows.length > limit;
    const page = rows.slice(0, limit);
    const last = page.at(-1);
    return {
      data: page.map(toView),
      pageInfo: {
        limit,
        hasNextPage,
        nextCursor:
          hasNextPage && last
            ? encodeCursor({ createdAt: last.created_at, id: last.id })
            : null,
      },
    };
  }

  /** Kept only to benchmark against. */
  async legacyList(query: LegacyListOrdersQuery) {
    const { page, pageSize, ...filters } = query;
    const sql = legacyListOrdersSql(filters, page, pageSize);
    const [rows, [{ total }]] = await Promise.all([
      this.db.query<OrderRow[]>(sql.list.text, sql.list.values),
      this.db.query<{ total: number }[]>(sql.count.text, sql.count.values),
    ]);
    return {
      data: rows.map(toView),
      pageInfo: {
        page,
        pageSize,
        total,
        totalPages: Math.ceil(total / pageSize),
      },
    };
  }

  async findOne(id: string): Promise<OrderView> {
    const sql = orderByIdSql(id);
    const [row] = await this.db.query<OrderRow[]>(sql.text, sql.values);
    if (!row) throw new NotFoundException(`order ${id} not found`);
    return toView(row);
  }

  /**
   * One conditional UPDATE: the transition check and the write are atomic, so
   * two operators moving the same order at once can't both succeed.
   */
  async updateStatus(id: string, status: OrderStatus): Promise<OrderView> {
    // Wrapped in a CTE so the driver returns plain rows for an UPDATE too.
    const updated = await this.db.query<{ id: string }[]>(
      `WITH updated AS (
         UPDATE orders SET status = $2, updated_at = now()
         WHERE id = $1 AND status = ANY($3::text[])
         RETURNING id
       )
       SELECT id::text FROM updated`,
      [id, status, allowedSourceStatuses(status)],
    );

    if (!updated.length) {
      const [current] = await this.db.query<{ status: OrderStatus }[]>(
        'SELECT status FROM orders WHERE id = $1',
        [id],
      );
      if (!current) throw new NotFoundException(`order ${id} not found`);
      throw new ConflictException(
        `order ${id} cannot move from ${current.status} to ${status}`,
      );
    }

    await this.cache.invalidate(DAILY_REPORT_CACHE);
    return this.findOne(id);
  }
}
