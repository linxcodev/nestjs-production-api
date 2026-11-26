import { z } from 'zod';

export const MAX_REPORT_DAYS = 92;

const DAY_MS = 86_400_000;

export const dailyReportQuerySchema = z
  .object({
    from: z.iso.date(),
    to: z.iso.date(),
    strategy: z.enum(['optimized', 'legacy']).default('optimized'),
  })
  .refine((q) => q.from <= q.to, {
    message: 'from must be on or before to',
    path: ['from'],
  })
  .refine(
    (q) => (Date.parse(q.to) - Date.parse(q.from)) / DAY_MS < MAX_REPORT_DAYS,
    { message: `range must be at most ${MAX_REPORT_DAYS} days`, path: ['to'] },
  );

export type DailyReportQuery = z.infer<typeof dailyReportQuerySchema>;
