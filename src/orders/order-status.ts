export const ORDER_STATUSES = [
  'pending',
  'printing',
  'quality_check',
  'packed',
  'shipped',
  'cancelled',
] as const;

export type OrderStatus = (typeof ORDER_STATUSES)[number];

/**
 * Allowed moves on the production floor. A card that fails QC goes back to
 * printing; shipped and cancelled orders are final.
 */
export const ORDER_TRANSITIONS: Record<OrderStatus, readonly OrderStatus[]> = {
  pending: ['printing', 'cancelled'],
  printing: ['quality_check', 'cancelled'],
  quality_check: ['packed', 'printing'],
  packed: ['shipped'],
  shipped: [],
  cancelled: [],
};

/** Statuses an order may be in for it to move to `target`. */
export function allowedSourceStatuses(target: OrderStatus): OrderStatus[] {
  return ORDER_STATUSES.filter((from) =>
    ORDER_TRANSITIONS[from].includes(target),
  );
}
