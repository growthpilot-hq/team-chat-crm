// The link to a company's own lead system, which stays its one record of
// leads. This app asks "is this number a lead?", reports that a chat happened,
// and mirrors the lead onto the contact as tags. The lead system wins on any
// difference. Each company has its own link, or none.

import type { SupabaseClient } from '@supabase/supabase-js';

import { isUniqueViolation } from '@/lib/contacts/dedupe';
import { decrypt } from '@/lib/whatsapp/encryption';

export interface LeadSummary {
  leadId: string;
  name: string;
  plate: string;
  status: string;
  salesman: string;
  /** Where the customer came from, already worded for a tag. */
  from: string;
  wants: 'Buying' | 'Selling';
}

/** What a customer's first words say about the website page they came from. */
export interface WebsiteHint {
  where: 'car_page' | 'form' | 'general';
  wants: 'buy' | 'sell';
  stockNo?: string;
  reference?: string;
}

export interface LeadLink {
  url: string;
  token: string;
  websiteUrl: string | null;
}

/** This company's lead system, or null: without one, nothing leaves the app. */
export async function leadLinkFor(db: SupabaseClient, accountId: string): Promise<LeadLink | null> {
  const { data, error } = await db
    .from('lead_links')
    .select('url, token, website_url')
    .eq('account_id', accountId)
    .maybeSingle();
  if (error) throw new Error(`lead link lookup failed: ${error.message}`);
  return data ? { url: data.url, token: decrypt(data.token), websiteUrl: data.website_url ?? null } : null;
}

async function leadSystem<T>(link: LeadLink, body: unknown): Promise<T> {
  const res = await fetch(`${link.url.replace(/\/$/, '')}/api/public/chat-link`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${link.token}` },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(15_000),
  });
  if (!res.ok) throw new Error(`lead system answered ${res.status}`);
  return (await res.json()) as T;
}

export interface ChatReport {
  phone: string;
  /** The salesman's name as the lead system knows it. */
  salesman: string;
  fromStaff: boolean;
  at: string;
  name?: string;
  website?: WebsiteHint;
}

export function reportChat(link: LeadLink, report: ChatReport) {
  return leadSystem<{ lead: LeadSummary | null; greetings: string[] }>(link, { action: 'message', ...report });
}

export async function lookupLeads(link: LeadLink, phones: string[]): Promise<Record<string, LeadSummary>> {
  return (await leadSystem<{ leads: Record<string, LeadSummary> }>(link, { action: 'lookup', phones })).leads;
}

export interface PublicVehicleFacts {
  label: string;
  price_myr: number;
  monthly_myr: number;
  status: 'available' | 'reserved' | 'sold';
  can_request_viewing: boolean;
  listing_url: string;
}

export async function lookupPublicVehicle(link: LeadLink, plate: string): Promise<PublicVehicleFacts | null> {
  const { vehicle } = await leadSystem<{ vehicle: PublicVehicleFacts | null }>(link, { action: 'vehicle', plate });
  return vehicle;
}

const SELLING = /\bsell my car\b|\bconsign(?:ment| or sell)?\b|jual kereta|卖我的车/i;

/** `greetings` are the website openers the company set in its lead system. */
export function websiteHint(text: string | undefined | null, greetings: string[] = []): WebsiteHint | null {
  const body = (text ?? '').trim();
  if (!body) return null;
  const lower = body.toLowerCase();
  const wants = SELLING.test(body) && !/buying/i.test(body) ? 'sell' : 'buy';

  const fromWebsite =
    /Page:\s*\/cars\//.test(body) || greetings.some((g) => g.trim() && lower.startsWith(g.trim().toLowerCase()));
  if (!fromWebsite) return null;

  const reference = /(?:Reference:\s*|my enquiry \()([A-Za-z0-9][A-Za-z0-9_-]{3,})/.exec(body)?.[1];
  // Car messages end the car's name with "(stock number)".
  const stockNo = reference ? undefined : /\(([A-Za-z0-9][A-Za-z0-9 _-]{1,29})\)(?=[.\s]|$)/.exec(body)?.[1];
  if (stockNo) return { where: 'car_page', wants: 'buy', stockNo };
  if (reference) return { where: 'form', wants, reference };
  return { where: 'general', wants };
}

const TAG_COLORS = {
  'From: ': '#6366f1',
  'Car: ': '#0ea5e9',
  'Wants: ': '#f59e0b',
  'Status: ': '#22c55e',
  'Salesman: ': '#64748b',
} as const;

const isLeadTag = (name: string) => Object.keys(TAG_COLORS).some((prefix) => name.startsWith(prefix));

export function leadTagNames(lead: LeadSummary): string[] {
  const values: [keyof typeof TAG_COLORS, string][] = [
    ['From: ', lead.from],
    ['Car: ', lead.plate],
    ['Wants: ', lead.wants],
    ['Status: ', lead.status],
    ['Salesman: ', lead.salesman],
  ];
  return values.filter(([, value]) => value).map(([prefix, value]) => `${prefix}${value}`);
}

async function tagId(db: SupabaseClient, accountId: string, userId: string, name: string): Promise<string> {
  const find = async () => {
    const { data, error } = await db.from('tags').select('id').eq('account_id', accountId).eq('name', name).limit(1);
    if (error) throw new Error(`tag lookup failed: ${error.message}`);
    return data?.[0]?.id as string | undefined;
  };
  const existing = await find();
  if (existing) return existing;
  const color = TAG_COLORS[`${name.split(': ')[0]}: ` as keyof typeof TAG_COLORS];
  const { data, error } = await db
    .from('tags')
    .insert({ account_id: accountId, user_id: userId, name, color })
    .select('id')
    .single();
  if (!error && data) return data.id as string;
  const raced = await find();
  if (raced) return raced;
  throw new Error(`tag create failed: ${error?.message}`);
}

/** Make the contact's lead tags match the lead. Tags staff add are left alone. */
export async function syncLeadTags(
  db: SupabaseClient,
  accountId: string,
  userId: string,
  contactId: string,
  lead: LeadSummary
): Promise<void> {
  const wanted: string[] = [];
  for (const name of leadTagNames(lead)) wanted.push(await tagId(db, accountId, userId, name));

  const { data: links, error } = await db
    .from('contact_tags')
    .select('tag_id, tag:tags(name)')
    .eq('contact_id', contactId);
  if (error) throw new Error(`contact tag lookup failed: ${error.message}`);
  const current = (links ?? []) as unknown as { tag_id: string; tag: { name: string } | null }[];

  const stale = current.filter((l) => l.tag && isLeadTag(l.tag.name) && !wanted.includes(l.tag_id)).map((l) => l.tag_id);
  if (stale.length) {
    const removed = await db.from('contact_tags').delete().eq('contact_id', contactId).in('tag_id', stale);
    if (removed.error) throw new Error(`tag removal failed: ${removed.error.message}`);
  }
  for (const id of wanted.filter((id) => !current.some((l) => l.tag_id === id))) {
    const added = await db.from('contact_tags').insert({ contact_id: contactId, tag_id: id });
    if (added.error && !isUniqueViolation(added.error)) throw new Error(`tagging failed: ${added.error.message}`);
  }
}
