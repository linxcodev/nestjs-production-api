import type { DataSourceOptions } from 'typeorm';
import { DataSource } from 'typeorm';
import type { Env } from '../config/env.js';
import { Customer, Order, Product } from '../orders/entities.js';
import { InitSchema1764100000000 } from './migrations/1764100000000-InitSchema.js';
import { OrderIndexes1764100000001 } from './migrations/1764100000001-OrderIndexes.js';

/** Shared by the Nest app, the CLI scripts and the e2e tests. */
export function dataSourceOptions(env: Env): DataSourceOptions {
  return {
    type: 'postgres',
    url: env.DATABASE_URL,
    entities: [Customer, Order, Product],
    // Imported as classes rather than globbed, so they work the same from
    // src (tsx, vitest) and from dist (node).
    migrations: [InitSchema1764100000000, OrderIndexes1764100000001],
    migrationsRun: env.DB_RUN_MIGRATIONS,
    synchronize: false,
    extra: {
      max: env.DB_POOL_MAX,
      statement_timeout: env.DB_STATEMENT_TIMEOUT_MS || undefined,
      application_name: 'nestjs-production-api',
    },
  };
}

export function createDataSource(env: Env): DataSource {
  return new DataSource(dataSourceOptions(env));
}
