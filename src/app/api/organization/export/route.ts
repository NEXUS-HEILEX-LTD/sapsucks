import { TRPCError } from '@trpc/server';
import { getHTTPStatusCodeFromError } from '@trpc/server/http';
import { type NextRequest, NextResponse } from 'next/server';
import { log } from '@/core/logging/logger';
import { REQUEST_ID_HEADER, requestIdFor } from '@/core/logging/request-id';
import type { RateLimitPolicy } from '@/core/security/rate-limit';
import { exportOrganization } from '@/modules/admin/organization-export';
import { createContext } from '@/server/trpc/context';
import { enforceRateLimit } from '@/server/trpc/rate-limit';
import type { Context } from '@/server/trpc/trpc';
import { db } from '@/shared/db/client';
import { writeAudit } from '@/shared/db/erp';

export const dynamic = 'force-dynamic';

const EXPORT_POLICY: RateLimitPolicy = { limit: 10, windowMs: 60 * 60_000 };
const STALLED_AFTER_MS = 2 * 60_000;

/** An export keeps a database connection until it is downloaded, so only a few may run at once. */
const MAX_RUNNING = 2;
const running = new Set<string>();

function claimSlot(orgId: string): void {
  if (running.has(orgId)) {
    throw new TRPCError({
      code: 'CONFLICT',
      message: 'An export of this organization is already running. Wait until it is finished.',
    });
  }
  if (running.size >= MAX_RUNNING) {
    throw new TRPCError({
      code: 'TOO_MANY_REQUESTS',
      message: 'Other exports are running right now. Try again in a few minutes.',
    });
  }
  running.add(orgId);
}

/** Records the export before any data leaves, so that breaking off the download does not hide it. */
async function recordExport(ctx: Context, user: NonNullable<Context['user']>): Promise<string> {
  const { slug } = await db.organization.findUniqueOrThrow({
    where: { id: user.orgId },
    select: { slug: true },
  });
  await writeAudit(db, {
    orgId: user.orgId,
    userId: user.id,
    entityType: 'Organization',
    entityId: user.orgId,
    action: 'EXPORT',
    origin: ctx,
  });
  return slug;
}

function rejectWhenStalled(write: Promise<void>): Promise<void> {
  let timer: NodeJS.Timeout | undefined;
  const stalled = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => reject(new Error('The client stopped reading the export')), STALLED_AFTER_MS);
  });
  return Promise.race([write, stalled]).finally(() => clearTimeout(timer));
}

/** The export as a response body. Its pace is the client's: every write waits to be read. */
function exportStream(orgId: string, requestId: string): ReadableStream<Uint8Array> {
  const encoder = new TextEncoder();
  const { readable, writable } = new TransformStream<Uint8Array, Uint8Array>();
  const writer = writable.getWriter();

  void exportOrganization(orgId, (text) => rejectWhenStalled(writer.write(encoder.encode(text))))
    .then(async () => {
      await writer.close();
      log('info', 'organization.exported', { requestId, orgId });
    })
    .catch(async (error: unknown) => {
      log('error', 'organization.export_failed', { requestId, orgId, error });
      // The response has started, so breaking it off is the only way left to say it is incomplete.
      await writer.abort(error);
    })
    .finally(() => running.delete(orgId));

  return readable;
}

export async function POST(req: NextRequest): Promise<Response> {
  const requestId = requestIdFor(req);
  const headers = { 'cache-control': 'no-store', [REQUEST_ID_HEADER]: requestId };

  try {
    const ctx = await createContext(req, requestId);
    const { user } = ctx;
    if (!user) {
      throw new TRPCError({ code: 'UNAUTHORIZED', message: 'Sign in again to export the organization.' });
    }
    if (user.role !== 'OWNER' || user.mustChangePassword) {
      throw new TRPCError({ code: 'FORBIDDEN', message: 'Only an owner can export the organization.' });
    }
    enforceRateLimit(ctx, 'organization-export', EXPORT_POLICY, user.orgId);

    claimSlot(user.orgId);
    let slug: string;
    try {
      slug = await recordExport(ctx, user);
    } catch (error) {
      running.delete(user.orgId);
      throw error;
    }

    const fileName = `sapsucks-${slug}-${new Date().toISOString().slice(0, 10)}.json`;
    return new Response(exportStream(user.orgId, requestId), {
      headers: {
        ...headers,
        'content-type': 'application/json; charset=utf-8',
        'content-disposition': `attachment; filename="${fileName}"`,
      },
    });
  } catch (error) {
    if (error instanceof TRPCError) {
      return NextResponse.json(
        { error: error.message, requestId },
        { status: getHTTPStatusCodeFromError(error), headers }
      );
    }
    log('error', 'http.request_crashed', { requestId, method: req.method, path: req.nextUrl.pathname, error });
    return NextResponse.json({ error: 'Internal server error', requestId }, { status: 500, headers });
  }
}
