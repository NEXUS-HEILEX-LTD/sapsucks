import { NextResponse } from 'next/server';
import { validateAuthConfiguration } from '@/core/auth/jwt';
import { log } from '@/core/logging/logger';
import { db } from '@/shared/db/client';

export const dynamic = 'force-dynamic';

export async function GET(): Promise<NextResponse> {
  try {
    validateAuthConfiguration();
    await db.user.findFirst({ select: { id: true } });

    return NextResponse.json(
      { status: 'ready' },
      { headers: { 'cache-control': 'no-store' } }
    );
  } catch (error) {
    log('error', 'readiness.failed', { error });
    return NextResponse.json(
      { status: 'unavailable' },
      {
        status: 503,
        headers: { 'cache-control': 'no-store', 'retry-after': '5' },
      }
    );
  }
}
