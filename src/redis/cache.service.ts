import { Inject, Injectable, Logger, OnModuleDestroy } from '@nestjs/common';
import { Redis } from 'ioredis';

export const REDIS = Symbol('REDIS');

export type CacheStatus = 'hit' | 'miss';

/**
 * Cache-aside on Redis, with two protections a plain get/set lacks:
 *
 * - Namespaced versions: writers bump `<namespace>:version` instead of
 *   scanning for keys to delete, and old entries expire by TTL.
 * - Single flight: concurrent misses for the same key in this process share
 *   one database query instead of all running it (cache stampede).
 *
 * If Redis is down the request still succeeds, straight from the database.
 */
@Injectable()
export class CacheService implements OnModuleDestroy {
  private readonly logger = new Logger(CacheService.name);
  private readonly inFlight = new Map<string, Promise<unknown>>();

  constructor(@Inject(REDIS) private readonly redis: Redis) {}

  async wrap<T>(
    namespace: string,
    key: string,
    ttlSeconds: number,
    load: () => Promise<T>,
  ): Promise<{ value: T; cache: CacheStatus }> {
    const fullKey = `${namespace}:v${await this.version(namespace)}:${key}`;

    const cached = await this.safe(() => this.redis.get(fullKey));
    if (cached != null) return { value: JSON.parse(cached) as T, cache: 'hit' };

    let pending = this.inFlight.get(fullKey) as Promise<T> | undefined;
    if (!pending) {
      pending = load()
        .then(async (value) => {
          await this.safe(() =>
            this.redis.set(fullKey, JSON.stringify(value), 'EX', ttlSeconds),
          );
          return value;
        })
        .finally(() => this.inFlight.delete(fullKey));
      this.inFlight.set(fullKey, pending);
    }
    return { value: await pending, cache: 'miss' };
  }

  /** Invalidates every entry in the namespace in O(1). */
  async invalidate(namespace: string): Promise<void> {
    await this.safe(() => this.redis.incr(`${namespace}:version`));
  }

  async ping(): Promise<void> {
    await this.redis.ping();
  }

  async onModuleDestroy(): Promise<void> {
    await this.redis.quit().catch(() => undefined);
  }

  private async version(namespace: string): Promise<string> {
    return (
      (await this.safe(() => this.redis.get(`${namespace}:version`))) ?? '0'
    );
  }

  private async safe<T>(op: () => Promise<T>): Promise<T | null> {
    try {
      return await op();
    } catch (error) {
      this.logger.warn(`redis unavailable: ${(error as Error).message}`);
      return null;
    }
  }
}
