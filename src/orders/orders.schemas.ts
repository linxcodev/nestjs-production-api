import { z } from 'zod';
import { ORDER_STATUSES } from './order-status.js';

const timestamp = z
  .union([z.iso.datetime({ offset: true }), z.iso.date()])
  .transform((value) => new Date(value));

/** Accepts ?status=a,b and ?status=a&status=b. */
const statusList = z
  .union([z.string(), z.array(z.string())])
  .transform((value) =>
    (Array.isArray(value) ? value : value.split(','))
      .map((s) => s.trim())
      .filter(Boolean),
  )
  .pipe(z.array(z.enum(ORDER_STATUSES)).min(1).max(ORDER_STATUSES.length));

export const orderFiltersSchema = z.object({
  status: statusList.optional(),
  customerId: z.coerce.number().int().positive().optional(),
  productionLine: z.coerce.number().int().min(1).max(8).optional(),
  /** Inclusive. */
  createdFrom: timestamp.optional(),
  /** Exclusive. */
  createdTo: timestamp.optional(),
});

export const listOrdersQuerySchema = orderFiltersSchema.extend({
  limit: z.coerce.number().int().min(1).max(100).default(20),
  cursor: z.string().max(200).optional(),
});

export const legacyListOrdersQuerySchema = orderFiltersSchema.extend({
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(20),
});

export const orderIdSchema = z
  .string()
  .regex(/^\d{1,18}$/, 'must be a numeric id');

export const updateStatusSchema = z.strictObject({
  status: z.enum(ORDER_STATUSES),
});

export type OrderFilters = z.infer<typeof orderFiltersSchema>;
export type ListOrdersQuery = z.infer<typeof listOrdersQuerySchema>;
export type LegacyListOrdersQuery = z.infer<typeof legacyListOrdersQuerySchema>;
export type UpdateStatusBody = z.infer<typeof updateStatusSchema>;
