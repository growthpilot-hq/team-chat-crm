// Run every few minutes: a status or salesman changed in a company's lead
// system shows on its chat tags without waiting for the customer to write again.

import { timingSafeEqual } from 'node:crypto';
import { NextResponse } from 'next/server';
import type { SupabaseClient } from '@supabase/supabase-js';

import { supabaseAdmin } from '@/lib/gateway/admin';
import { leadLinkFor, lookupLeads, syncLeadTags, type LeadLink } from '@/lib/gateway/lead-link';

export const dynamic = 'force-dynamic';
export const maxDuration = 300;

const PAGE = 200;

function isCron(request: Request) {
  const secret = process.env.CRON_SECRET;
  if (!secret) return false;
  const given = Buffer.from(request.headers.get('authorization') ?? '');
  const want = Buffer.from(`Bearer ${secret}`);
  return given.length === want.length && timingSafeEqual(given, want);
}

const digits = (phone: string | null) => (phone ?? '').replace(/\D/g, '');

/** One company's contacts, and only theirs, against that company's lead system. */
async function refreshCompany(db: SupabaseClient, accountId: string, link: LeadLink) {
  let updated = 0;
  let failed = 0;
  for (let from = 0; ; from += PAGE) {
    const { data, error } = await db
      .from('contacts')
      .select('id, account_id, user_id, phone')
      .eq('account_id', accountId)
      .order('id')
      .range(from, from + PAGE - 1);
    if (error) throw new Error(`Could not read contacts: ${error.message}`);
    if (!data?.length) break;

    const leads = await lookupLeads(link, data.map((c) => digits(c.phone)).filter(Boolean));
    for (const contact of data) {
      const lead = leads[digits(contact.phone)];
      if (!lead) continue;
      try {
        await syncLeadTags(db, contact.account_id, contact.user_id, contact.id, lead);
        updated += 1;
      } catch (err) {
        failed += 1;
        console.error('[team] tag refresh failed:', err instanceof Error ? err.message : err);
      }
    }
    if (data.length < PAGE) break;
  }
  return { updated, failed };
}

export async function GET(request: Request) {
  if (!isCron(request)) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });

  const db = supabaseAdmin();
  const { data: links, error } = await db.from('lead_links').select('account_id');
  if (error) return NextResponse.json({ error: 'Could not read lead links' }, { status: 500 });

  let updated = 0;
  let failed = 0;
  for (const { account_id } of links ?? []) {
    // One company's lead system being down must not stop the others.
    try {
      const link = await leadLinkFor(db, account_id);
      if (!link) continue;
      const result = await refreshCompany(db, account_id, link);
      updated += result.updated;
      failed += result.failed;
    } catch (err) {
      failed += 1;
      console.error('[team] tag refresh failed:', err instanceof Error ? err.message : err);
    }
  }
  return NextResponse.json({ ok: failed === 0, updated, failed });
}
