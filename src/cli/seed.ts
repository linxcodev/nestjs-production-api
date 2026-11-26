/**
 * npm run seed                      # 1,000,000 orders
 * SEED_ORDERS=50000 npm run seed    # smaller dataset
 * In Docker: docker compose exec api node dist/cli/seed.js
 */
import pg from 'pg';
import { loadEnv } from '../config/env.js';
import { createDataSource } from '../database/data-source.js';
import { DEFAULT_SEED, seedDatabase } from '../database/seed.js';

const env = loadEnv();
const num = (name: string, fallback: number) =>
  process.env[name] ? Number(process.env[name]) : fallback;

const dataSource = createDataSource({ ...env, DB_RUN_MIGRATIONS: false });
await dataSource.initialize();
const ran = await dataSource.runMigrations();
if (ran.length) console.log(`migrations: ${ran.map((m) => m.name).join(', ')}`);
await dataSource.destroy();

const client = new pg.Client({ connectionString: env.DATABASE_URL });
await client.connect();
try {
  await seedDatabase(client, {
    ...DEFAULT_SEED,
    orders: num('SEED_ORDERS', DEFAULT_SEED.orders),
    customers: num('SEED_CUSTOMERS', DEFAULT_SEED.customers),
    days: num('SEED_DAYS', DEFAULT_SEED.days),
    log: (message) => console.log(`[seed] ${message}`),
  });
} finally {
  await client.end();
}
