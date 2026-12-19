import { type NextRequest, NextResponse } from 'next/server';
import { validateAuthConfiguration } from '@/core/auth/jwt';
import { registrationMode } from '@/core/auth/registration-mode';
import { log } from '@/core/logging/logger';
import { REQUEST_ID_HEADER, requestIdFor } from '@/core/logging/request-id';
import { db } from '@/shared/db/client';

export const dynamic = 'force-dynamic';

export async function GET(req: NextRequest): Promise<NextResponse> {
  const requestId = requestIdFor(req);
  const headers = { 'cache-control': 'no-store', [REQUEST_ID_HEADER]: requestId };

  try {
    validateAuthConfiguration();
    registrationMode(); // Throws when REGISTRATION_MODE has an invalid value.
    await db.user.findFirst({ select: { id: true } });

    return NextResponse.json({ status: 'ready' }, { headers });
  } catch (error) {
    log('error', 'readiness.failed', { requestId, error });
    return NextResponse.json(
      { status: 'unavailable' },
      { status: 503, headers: { ...headers, 'retry-after': '5' } }
    );
  }
}
