import type { SeedOptions } from '../src/database/seed.js';

/** Small and fixed, so every assertion is deterministic. */
export const TEST_SEED: SeedOptions = {
  orders: 6_000,
  customers: 200,
  products: 10,
  days: 20,
  end: new Date('2026-11-20T12:00:00.000Z'),
  batchSize: 2_000,
  randomSeed: 0.42,
};

/** Covers every seeded order in Asia/Jakarta days. */
export const FULL_RANGE = { from: '2026-10-31', to: '2026-11-20' };
