import { BadRequestException } from '@nestjs/common';

/**
 * Opaque keyset cursor: the sort key of the last row on the page.
 * Clients pass it back verbatim; they should never build one.
 */
export interface OrderCursor {
  createdAt: Date;
  id: string;
}

export function encodeCursor(cursor: OrderCursor): string {
  return Buffer.from(
    JSON.stringify([cursor.createdAt.toISOString(), cursor.id]),
  ).toString('base64url');
}

export function decodeCursor(raw: string): OrderCursor {
  try {
    const parsed: unknown = JSON.parse(
      Buffer.from(raw, 'base64url').toString('utf8'),
    );
    if (
      Array.isArray(parsed) &&
      parsed.length === 2 &&
      typeof parsed[0] === 'string' &&
      typeof parsed[1] === 'string' &&
      /^\d{1,19}$/.test(parsed[1])
    ) {
      const createdAt = new Date(parsed[0]);
      if (!Number.isNaN(createdAt.getTime()))
        return { createdAt, id: parsed[1] };
    }
  } catch {
    // fall through
  }
  throw new BadRequestException('cursor: invalid or expired cursor');
}
