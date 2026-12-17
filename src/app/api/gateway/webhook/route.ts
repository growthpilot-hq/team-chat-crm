import { createHmac, timingSafeEqual } from 'node:crypto';
import { after, NextResponse } from 'next/server';

import { supabaseAdmin } from '@/lib/gateway/admin';
import { ingestGatewayEvent, type GatewayEvent } from '@/lib/gateway/ingest';
import { readCappedBody } from '@/lib/whatsapp/webhook-body';

// Media arrives inside the event as base64: 16 MB of file is about 22 MB of text.
const MAX_BODY_BYTES = 24 * 1024 * 1024;

function signedByGateway(raw: string, header: string | null): boolean {
  const secret = process.env.GATEWAY_WEBHOOK_SECRET;
  if (!secret || !header) return false;
  const expected = Buffer.from(`sha256=${createHmac('sha256', secret).update(raw).digest('hex')}`);
  const given = Buffer.from(header);
  return given.length === expected.length && timingSafeEqual(given, expected);
}

export async function POST(request: Request) {
  const body = await readCappedBody(request, MAX_BODY_BYTES);
  if (body === null) return NextResponse.json({ error: 'Payload too large' }, { status: 413 });
  if (!signedByGateway(body, request.headers.get('x-openwa-signature'))) {
    return NextResponse.json({ error: 'Invalid signature' }, { status: 401 });
  }

  let event: GatewayEvent;
  try {
    event = JSON.parse(body) as GatewayEvent;
  } catch {
    return NextResponse.json({ error: 'Invalid JSON' }, { status: 400 });
  }
  if (!event?.event || !event.sessionId || !event.data) {
    return NextResponse.json({ ok: true });
  }

  try {
    const outcome = await ingestGatewayEvent(supabaseAdmin(), event, (task) => after(task));
    return NextResponse.json({ ok: true, outcome });
  } catch (err) {
    // A 500 makes the gateway deliver the event again.
    console.error('[gateway] webhook failed:', err instanceof Error ? err.message : err);
    return NextResponse.json({ error: 'Processing failed' }, { status: 500 });
  }
}
