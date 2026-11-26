import { Module } from '@nestjs/common';
import { ConfigModule, ConfigService } from '@nestjs/config';
import { TypeOrmModule } from '@nestjs/typeorm';
import { envSchema, type Env } from './config/env.js';
import { dataSourceOptions } from './database/data-source.js';
import { HealthModule } from './health/health.module.js';
import { OrdersModule } from './orders/orders.module.js';
import { RedisModule } from './redis/redis.module.js';
import { ReportsModule } from './reports/reports.module.js';

@Module({
  imports: [
    ConfigModule.forRoot({ isGlobal: true, validationSchema: envSchema }),
    TypeOrmModule.forRootAsync({
      inject: [ConfigService],
      // ConfigService holds the validated, coerced values.
      useFactory: (config: ConfigService<Env, true>) =>
        dataSourceOptions(
          Object.fromEntries(
            (Object.keys(envSchema.shape) as (keyof Env)[]).map((key) => [
              key,
              config.get(key, { infer: true }),
            ]),
          ) as Env,
        ),
    }),
    RedisModule,
    OrdersModule,
    ReportsModule,
    HealthModule,
  ],
})
export class AppModule {}
