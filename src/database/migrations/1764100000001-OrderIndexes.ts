import type { MigrationInterface, QueryRunner } from 'typeorm';
import { createOrderIndexes, dropOrderIndexes } from '../order-indexes.js';

/**
 * The "after": composite indexes that match how orders are filtered and
 * sorted, plus extended statistics for the daily report (see order-indexes.ts).
 * On a live table you would build the indexes with CREATE INDEX CONCURRENTLY
 * in a migration with `transaction = false`; a fresh database doesn't need it.
 */
export class OrderIndexes1764100000001 implements MigrationInterface {
  name = 'OrderIndexes1764100000001';

  async up(q: QueryRunner): Promise<void> {
    await createOrderIndexes((sql) => q.query(sql));
    await q.query('ANALYZE orders');
  }

  async down(q: QueryRunner): Promise<void> {
    await dropOrderIndexes((sql) => q.query(sql));
  }
}
