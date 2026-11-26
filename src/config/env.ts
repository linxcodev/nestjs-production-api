import { z } from 'zod';

export const envSchema = z.object({
  NODE_ENV: z
    .enum(['development', 'test', 'production'])
    .default('development'),
  PORT: z.coerce.number().int().positive().default(3000),

  DATABASE_URL: z
    .string()
    .default('postgres://orders:orders@localhost:5432/orders'),
  DB_POOL_MAX: z.coerce.number().int().positive().default(20),
  /** Kills runaway queries instead of letting them hold a pool connection. */
  DB_STATEMENT_TIMEOUT_MS: z.coerce.number().int().min(0).default(30_000),
  DB_RUN_MIGRATIONS: z.stringbool().default(true),

  REDIS_URL: z.string().default('redis://localhost:6379'),
  REPORT_CACHE_TTL_SECONDS: z.coerce.number().int().positive().default(60),
  /** Production days are counted in the factory's local time, not UTC. */
  REPORT_TIMEZONE: z.string().default('Asia/Jakarta'),
});

export type Env = z.infer<typeof envSchema>;

export function loadEnv(source: NodeJS.ProcessEnv = process.env): Env {
  return envSchema.parse(source);
}
