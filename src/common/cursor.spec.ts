import { BadRequestException } from '@nestjs/common';
import { decodeCursor, encodeCursor } from './cursor.js';

describe('order cursor', () => {
  it('round-trips the sort key exactly, to the millisecond', () => {
    const cursor = {
      createdAt: new Date('2026-11-20T03:04:05.678Z'),
      id: '987654',
    };
    expect(decodeCursor(encodeCursor(cursor))).toEqual(cursor);
  });

  it('is URL-safe', () => {
    const raw = encodeCursor({ createdAt: new Date(), id: '9007199254740993' });
    expect(raw).toMatch(/^[A-Za-z0-9_-]+$/);
  });

  it.each([
    ['garbage', 'not-a-cursor'],
    ['wrong shape', Buffer.from('{"a":1}').toString('base64url')],
    ['bad date', Buffer.from('["nope","1"]').toString('base64url')],
    [
      'non-numeric id',
      Buffer.from('["2026-01-01T00:00:00Z","1;drop"]').toString('base64url'),
    ],
  ])('rejects %s with a 400', (_, raw) => {
    expect(() => decodeCursor(raw)).toThrow(BadRequestException);
  });
});
