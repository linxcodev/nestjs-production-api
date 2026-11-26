import { ORDER_STATUSES } from '../orders/order-status.js';
import { daysBetween, toDenseGrid } from './daily-grid.js';

describe('daily report grid', () => {
  it('lists every day in the range, inclusive, across a month boundary', () => {
    expect(daysBetween('2026-10-30', '2026-11-02')).toEqual([
      '2026-10-30',
      '2026-10-31',
      '2026-11-01',
      '2026-11-02',
    ]);
  });

  it('fills days and statuses with no orders with zeros, in status order', () => {
    const grid = toDenseGrid('2026-11-01', '2026-11-02', [
      {
        day: '2026-11-02',
        status: 'shipped',
        orders: 3,
        cards: '30',
        revenue: '150000.00',
      },
    ]);

    expect(grid).toHaveLength(2 * ORDER_STATUSES.length);
    expect(grid.map((r) => r.status).slice(0, ORDER_STATUSES.length)).toEqual([
      ...ORDER_STATUSES,
    ]);
    expect(
      grid.find((r) => r.day === '2026-11-02' && r.status === 'shipped'),
    ).toEqual({
      day: '2026-11-02',
      status: 'shipped',
      orders: 3,
      cards: 30,
      revenue: '150000.00',
    });
    expect(
      grid.find((r) => r.day === '2026-11-01' && r.status === 'pending'),
    ).toEqual({
      day: '2026-11-01',
      status: 'pending',
      orders: 0,
      cards: 0,
      revenue: '0.00',
    });
  });
});
