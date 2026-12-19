import { type NextRequest, NextResponse } from 'next/server';
import { REQUEST_ID_HEADER, requestIdFor } from '@/core/logging/request-id';

export const dynamic = 'force-dynamic';

export function GET(req: NextRequest): NextResponse {
  return NextResponse.json(
    { status: 'ok' },
    {
      headers: {
        'cache-control': 'no-store',
        [REQUEST_ID_HEADER]: requestIdFor(req),
      },
    }
  );
}
