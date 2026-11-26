import pg from 'pg';
import { loadEnv } from '../src/config/env.js';
import { createDataSource } from '../src/database/data-source.js';
import { seedDatabase } from '../src/database/seed.js';
import { TEST_SEED } from './fixtures.js';

export default async function setup() {
  const env = loadEnv();
  if (!/test/.test(new URL(env.DATABASE_URL).pathname))
    throw new Error(
      `refusing to seed a non-test database: ${env.DATABASE_URL}`,
    );

  const dataSource = createDataSource({ ...env, DB_RUN_MIGRATIONS: false });
  await dataSource.initialize();
  await dataSource.runMigrations();
  await dataSource.destroy();

  const client = new pg.Client({ connectionString: env.DATABASE_URL });
  await client.connect();
  await seedDatabase(client, TEST_SEED);
  await client.end();
}
