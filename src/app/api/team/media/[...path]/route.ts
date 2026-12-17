import { NextResponse } from 'next/server';

import { supabaseAdmin } from '@/lib/gateway/admin';
import { signReadableMedia } from '@/lib/gateway/media';
import { mediaPathFrom, mediaUrlFor } from '@/lib/gateway/media-url';
import { createClient } from '@/lib/supabase/server';

export async function GET(_request: Request, { params }: { params: Promise<{ path: string[] }> }) {
  const path = mediaPathFrom(mediaUrlFor((await params).path.join('/')));
  if (!path) return NextResponse.json({ error: 'Not found' }, { status: 404 });

  const db = await createClient();
  const { data } = await db.auth.getUser();
  if (!data.user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });

  const url = await signReadableMedia(db, supabaseAdmin, path, 300);
  if (!url) return NextResponse.json({ error: 'Not found' }, { status: 404 });
  return NextResponse.redirect(url, { status: 307, headers: { 'Cache-Control': 'private, no-store' } });
}
