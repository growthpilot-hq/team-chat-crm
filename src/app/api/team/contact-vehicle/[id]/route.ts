import { NextResponse } from 'next/server';

import { requireRole, toErrorResponse } from '@/lib/auth/account';
import { supabaseAdmin } from '@/lib/gateway/admin';
import { leadLinkFor, lookupPublicVehicle } from '@/lib/gateway/lead-link';
import { checkRateLimit, rateLimitResponse, RATE_LIMITS } from '@/lib/rate-limit';

export async function GET(_request: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const { supabase, accountId, userId } = await requireRole('agent');
    const limit = checkRateLimit(`contact-vehicle:${userId}`, RATE_LIMITS.publicApi);
    if (!limit.success) return rateLimitResponse(limit);

    const { id } = await params;
    const { data: contact, error: contactError } = await supabase
      .from('contacts').select('id').eq('account_id', accountId).eq('id', id).maybeSingle();
    if (contactError) throw contactError;
    if (!contact) return NextResponse.json({ error: 'Contact not found' }, { status: 404 });

    const { data: tags, error: tagError } = await supabase
      .from('contact_tags').select('tag:tags(name)').eq('contact_id', contact.id);
    if (tagError) throw tagError;
    const plates = new Set((tags ?? []).flatMap(({ tag }) => {
      const row = tag as unknown as { name: string } | null;
      return row?.name.startsWith('Car: ') ? [row.name.slice('Car: '.length).trim()] : [];
    }).filter(Boolean));
    if (plates.size !== 1) return NextResponse.json({ vehicle: null });
    const link = await leadLinkFor(supabaseAdmin(), accountId);
    if (!link) return NextResponse.json({ error: 'No lead system is linked' }, { status: 503 });

    const [plate] = plates;
    try {
      const found = await lookupPublicVehicle(link, plate);
      // A listing path is on the company's own website.
      const vehicle = found && {
        ...found,
        listing_url: /^\/cars\/[a-z0-9-]+$/i.test(found.listing_url)
          ? new URL(found.listing_url, link.websiteUrl ?? link.url).href
          : '',
      };
      return NextResponse.json({ vehicle }, { headers: { 'Cache-Control': 'no-store' } });
    } catch {
      return NextResponse.json({ error: 'Could not check the listing in the lead system' }, { status: 502 });
    }
  } catch (error) {
    return toErrorResponse(error);
  }
}
