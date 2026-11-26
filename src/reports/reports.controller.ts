import { Controller, Get, Headers, Query, Res } from '@nestjs/common';
import {
  ApiBadRequestResponse,
  ApiGatewayTimeoutResponse,
  ApiHeader,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
} from '@nestjs/swagger';
import type { Response } from 'express';
import {
  dailyReportQuerySchema,
  type DailyReportQuery,
} from './reports.schemas.js';
import { ReportsService } from './reports.service.js';

@ApiTags('reports')
@Controller({ path: 'reports', version: '1' })
export class ReportsController {
  constructor(private readonly reports: ReportsService) {}

  @Get('daily-production')
  @ApiOperation({
    summary: 'Orders, cards and revenue per day per status',
    description:
      'strategy=optimized (default) is a single indexed aggregate cached in Redis. ' +
      'strategy=legacy is the original correlated-subquery version, kept to benchmark against; it is never cached.',
  })
  @ApiHeader({
    name: 'Cache-Control',
    required: false,
    description: 'no-cache skips Redis and queries Postgres',
  })
  @ApiOkResponse({
    description: 'X-Cache response header: HIT, MISS or BYPASS',
  })
  @ApiBadRequestResponse()
  @ApiGatewayTimeoutResponse({
    description: 'Query exceeded DB_STATEMENT_TIMEOUT_MS',
  })
  async dailyProduction(
    @Query({ schema: dailyReportQuerySchema }) query: DailyReportQuery,
    @Headers('cache-control') cacheControl: string | undefined,
    @Res({ passthrough: true }) res: Response,
  ) {
    const started = performance.now();
    const { report, cache } = await this.reports.dailyProduction(query, {
      bypassCache: cacheControl?.includes('no-cache'),
    });
    const durationMs = Math.round((performance.now() - started) * 100) / 100;

    res.setHeader('X-Cache', cache.toUpperCase());
    res.setHeader('Server-Timing', `report;dur=${durationMs}`);
    return { ...report, meta: { strategy: query.strategy, cache, durationMs } };
  }
}
