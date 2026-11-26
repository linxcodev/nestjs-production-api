import {
  allowedSourceStatuses,
  ORDER_STATUSES,
  ORDER_TRANSITIONS,
} from './order-status.js';

describe('order status transitions', () => {
  it('only lets pending and printing orders be cancelled', () => {
    expect(allowedSourceStatuses('cancelled')).toEqual(['pending', 'printing']);
  });

  it('sends failed QC back to printing', () => {
    expect(allowedSourceStatuses('printing')).toEqual([
      'pending',
      'quality_check',
    ]);
  });

  it('nothing can become pending again', () => {
    expect(allowedSourceStatuses('pending')).toEqual([]);
  });

  it('shipped and cancelled are final', () => {
    expect(ORDER_TRANSITIONS.shipped).toEqual([]);
    expect(ORDER_TRANSITIONS.cancelled).toEqual([]);
  });

  it('every transition targets a known status', () => {
    for (const targets of Object.values(ORDER_TRANSITIONS))
      for (const t of targets) expect(ORDER_STATUSES).toContain(t);
  });
});
