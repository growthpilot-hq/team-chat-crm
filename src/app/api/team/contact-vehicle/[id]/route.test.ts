import { beforeEach, expect, test, vi } from 'vitest';

const mocked = vi.hoisted(() => ({
  contact: { id: 'contact-1' } as { id: string } | null,
  plates: ['ABC1234'],
  lookup: vi.fn(),
  filter: vi.fn(),
}));

vi.mock('@/lib/auth/account', () => ({
  requireRole: async () => ({
    accountId: 'acme',
    userId: 'staff-1',
    supabase: {
      from: (name: string) => {
        const query = {
          select: () => query,
          eq: (field: string, value: string) => {
            mocked.filter(name, field, value);
            return name === 'contact_tags'
              ? Promise.resolve({ data: mocked.plates.map((plate) => ({ tag: { name: `Car: ${plate}` } })), error: null })
              : query;
          },
          maybeSingle: async () => ({ data: mocked.contact, error: null }),
        };
        return query;
      },
    },
  }),
  toErrorResponse: () => Response.json({ error: 'internal' }, { status: 500 }),
}));

vi.mock('@/lib/gateway/admin', () => ({ supabaseAdmin: () => ({}) }));
vi.mock('@/lib/gateway/lead-link', () => ({
  leadLinkFor: async () => ({ url: 'https://leads.acme.test', token: 't', websiteUrl: 'https://cars.acme.test' }),
  lookupPublicVehicle: mocked.lookup,
}));

import { GET } from './route';

const request = () => GET(new Request('https://chat.example/api/team/contact-vehicle/contact-1'), {
  params: Promise.resolve({ id: 'contact-1' }),
});

beforeEach(() => {
  vi.clearAllMocks();
  mocked.contact = { id: 'contact-1' };
  mocked.plates = ['ABC1234'];
});

test('reads the linked plate and forwards the current outward lead system figures', async () => {
  const vehicle = {
    label: '2011 Honda City', price_myr: 51000, monthly_myr: 937, status: 'available',
    can_request_viewing: true, listing_url: '/cars/honda-city',
  };
  mocked.lookup.mockResolvedValue(vehicle);
  const res = await request();
  expect(res.status).toBe(200);
  expect(res.headers.get('cache-control')).toBe('no-store');
  // The listing path is opened on the company's own website.
  expect(await res.json()).toEqual({ vehicle: { ...vehicle, listing_url: `https://cars.acme.test${vehicle.listing_url}` } });
  expect(mocked.filter).toHaveBeenCalledWith('contacts', 'account_id', 'acme');
  expect(mocked.lookup).toHaveBeenCalledWith(expect.objectContaining({ url: 'https://leads.acme.test' }), 'ABC1234');
});

test('does not ask the lead system when the contact is inaccessible or has conflicting vehicle tags', async () => {
  mocked.contact = null;
  expect((await request()).status).toBe(404);
  mocked.contact = { id: 'contact-1' };
  mocked.plates = ['ABC1234', 'DEF5678'];
  expect(await (await request()).json()).toEqual({ vehicle: null });
  expect(mocked.lookup).not.toHaveBeenCalled();
});
