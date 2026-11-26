import { GatewayTimeoutException, Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource, QueryFailedError } from 'typeorm';
import { DAILY_REPORT_CACHE } from '../common/cache-namespaces.js';
import type { Env } from '../config/env.js';
import { CacheService } from '../redis/cache.service.js';
import { normalise, toDenseGrid, type ReportRow } from './daily-grid.js';
import type { DailyReportQuery } from './reports.schemas.js';
import { dailyReportSql, legacyDailyReportSql } from './reports.sql.js';

export interface DailyReport {
  from: string;
  to: string;
  timezone: string;
  rows: ReportRow[];
  summary: { orders: number; cards: number };
}

export type ReportCache = 'hit' | 'miss' | 'bypass';

@Injectable()
export class ReportsService {
  private readonly timezone: string;
  private readonly ttl: number;

  constructor(
    @InjectDataSource() private readonly db: DataSource,
    private readonly cache: CacheService,
    config: ConfigService<Env, true>,
  ) {
    this.timezone = config.get('REPORT_TIMEZONE', { infer: true });
    this.ttl = config.get('REPORT_CACHE_TTL_SECONDS', { infer: true });
  }

  async dailyProduction(
    query: DailyReportQuery,
    options: { bypassCache?: boolean } = {},
  ): Promise<{ report: DailyReport; cache: ReportCache }> {
    const { from, to, strategy } = query;

    if (strategy === 'legacy')
      return { report: await this.legacy(from, to), cache: 'bypass' };
    if (options.bypassCache)
      return { report: await this.optimized(from, to), cache: 'bypass' };

    const { value, cache } = await this.cache.wrap(
      DAILY_REPORT_CACHE,
      `${this.timezone}:${from}:${to}`,
      this.ttl,
      () => this.optimized(from, to),
    );
    return { report: value, cache };
  }

  private async optimized(from: string, to: string): Promise<DailyReport> {
    const sql = dailyReportSql(from, to, this.timezone);
    return this.build(from, to, toDenseGrid(from, to, await this.run(sql)));
  }

  private async legacy(from: string, to: string): Promise<DailyReport> {
    const sql = legacyDailyReportSql(from, to, this.timezone);
    return this.build(from, to, normalise(await this.run(sql)));
  }

  private async run(sql: { text: string; values: unknown[] }) {
    try {
      return await this.db.query(sql.text, sql.values);
    } catch (error) {
      // 57014 = query_canceled, raised by statement_timeout.
      if (
        error instanceof QueryFailedError &&
        (error.driverError as { code?: string }).code === '57014'
      )
        throw new GatewayTimeoutException('report query timed out');
      throw error;
    }
  }

  private build(from: string, to: string, rows: ReportRow[]): DailyReport {
    return {
      from,
      to,
      timezone: this.timezone,
      rows,
      summary: {
        orders: rows.reduce((n, r) => n + r.orders, 0),
        cards: rows.reduce((n, r) => n + r.cards, 0),
      },
    };
  }
}
