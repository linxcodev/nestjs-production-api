import { Global, Module } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Redis } from 'ioredis';
import type { Env } from '../config/env.js';
import { CacheService, REDIS } from './cache.service.js';

@Global()
@Module({
  providers: [
    {
      provide: REDIS,
      inject: [ConfigService],
      useFactory: (config: ConfigService<Env, true>) =>
        new Redis(config.get('REDIS_URL', { infer: true }), {
          // Fail fast to the database instead of waiting on a Redis that is down.
          maxRetriesPerRequest: 1,
          connectTimeout: 2_000,
        }),
    },
    CacheService,
  ],
  exports: [CacheService],
})
export class RedisModule {}
