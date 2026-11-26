import { ORDER_STATUSES, type OrderStatus } from '../orders/order-status.js';

export interface ReportRow {
  day: string;
  status: OrderStatus;
  orders: number;
  cards: number;
  revenue: string;
}

interface RawRow {
  day: string;
  status: OrderStatus;
  orders: number;
  cards: string | number;
  revenue: string;
}

/** Every day in [from, to], as YYYY-MM-DD. */
export function daysBetween(from: string, to: string): string[] {
  const days: string[] = [];
  for (
    let t = Date.parse(`${from}T00:00:00Z`);
    t <= Date.parse(`${to}T00:00:00Z`);
    t += 86_400_000
  )
    days.push(new Date(t).toISOString().slice(0, 10));
  return days;
}

/**
 * A GROUP BY returns only the cells that have orders. The report promises one
 * row per day per status, in status order, so fill the gaps with zeros.
 */
export function toDenseGrid(
  from: string,
  to: string,
  rows: RawRow[],
): ReportRow[] {
  const byKey = new Map(rows.map((r) => [`${r.day}|${r.status}`, r]));
  return daysBetween(from, to).flatMap((day) =>
    ORDER_STATUSES.map((status) => {
      const row = byKey.get(`${day}|${status}`);
      return {
        day,
        status,
        orders: row?.orders ?? 0,
        cards: Number(row?.cards ?? 0),
        revenue: row?.revenue ?? '0.00',
      };
    }),
  );
}

/** The legacy query already returns every cell; only normalise types. */
export function normalise(rows: RawRow[]): ReportRow[] {
  return rows.map((r) => ({ ...r, cards: Number(r.cards) }));
}
