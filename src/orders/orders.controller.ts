import { Body, Controller, Get, Param, Patch, Query } from '@nestjs/common';
import {
  ApiBadRequestResponse,
  ApiConflictResponse,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
} from '@nestjs/swagger';
import {
  legacyListOrdersQuerySchema,
  listOrdersQuerySchema,
  orderIdSchema,
  updateStatusSchema,
  type LegacyListOrdersQuery,
  type ListOrdersQuery,
  type UpdateStatusBody,
} from './orders.schemas.js';
import { OrdersService } from './orders.service.js';

@ApiTags('orders')
@Controller({ path: 'orders', version: '1' })
export class OrdersController {
  constructor(private readonly orders: OrdersService) {}

  @Get()
  @ApiOperation({
    summary: 'List orders, newest first, with cursor pagination',
    description:
      'Pass pageInfo.nextCursor back as ?cursor= for the next page. Filters combine with AND.',
  })
  @ApiOkResponse({
    description:
      '{ data: Order[], pageInfo: { limit, hasNextPage, nextCursor } }',
  })
  @ApiBadRequestResponse({ description: 'Invalid filter or cursor' })
  list(@Query({ schema: listOrdersQuerySchema }) query: ListOrdersQuery) {
    return this.orders.list(query);
  }

  @Get('legacy')
  @ApiOperation({
    summary: 'OFFSET pagination with a total count (benchmark baseline only)',
    deprecated: true,
  })
  legacyList(
    @Query({ schema: legacyListOrdersQuerySchema })
    query: LegacyListOrdersQuery,
  ) {
    return this.orders.legacyList(query);
  }

  @Get(':id')
  @ApiOperation({ summary: 'Get one order' })
  @ApiNotFoundResponse()
  findOne(@Param('id', { schema: orderIdSchema }) id: string) {
    return this.orders.findOne(id);
  }

  @Patch(':id/status')
  @ApiOperation({
    summary: 'Move an order to its next production status',
    description:
      'pending → printing → quality_check → packed → shipped. QC can send an order back to printing; pending and printing orders can be cancelled.',
  })
  @ApiNotFoundResponse()
  @ApiConflictResponse({
    description: 'Transition not allowed from the current status',
  })
  updateStatus(
    @Param('id', { schema: orderIdSchema }) id: string,
    @Body({ schema: updateStatusSchema }) body: UpdateStatusBody,
  ) {
    return this.orders.updateStatus(id, body.status);
  }
}
