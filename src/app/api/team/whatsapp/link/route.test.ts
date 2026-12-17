import { beforeEach, describe, expect, it, vi } from 'vitest';

import { fakeDb, type Row } from '@/lib/gateway/fake-db.test-helper';

const BOSS = '11111111-1111-1111-1111-111111111111';
const STAFF = '22222222-2222-2222-2222-222222222222';
const OTHER = '33333333-3333-3333-3333-333333333333';

const h = vi.hoisted(() => ({ db: null as unknown }));
vi.mock('@/lib/gateway/admin', () => ({ supabaseAdmin: () => h.db }));
vi.mock('@/lib/gateway/helper-status', () => ({ helperIsUp: async () => true }));
vi.mock('@/lib/auth/account', () => ({
  requireRole: async () => ({ userId: BOSS, accountId: 'acme' }),
  toErrorResponse: () => Response.json({ error: 'internal' }, { status: 500 }),
}));

import { POST } from './route';

const post = () =>
  POST(
    new Request('https://chat.example/api/team/whatsapp/link', {
      method: 'POST',
      body: JSON.stringify({ userId: STAFF, label: 'Aiman' }),
    })
  );

const seed = (requests: Row[]) => {
  const { db, tables } = fakeDb({
    profiles: [
      { user_id: BOSS, account_id: 'acme' },
      { user_id: STAFF, account_id: 'acme' },
      { user_id: OTHER, account_id: 'globex' },
    ],
    team_restart_requests: requests,
  });
  h.db = db;
  return tables;
};

const waiting = (by: string): Row => ({ id: 'r1', requested_by: by, state: 'scan', created_at: new Date().toISOString() });

describe('linking a number', () => {
  beforeEach(() => vi.clearAllMocks());

  it('is not blocked by another company waiting for its scan', async () => {
    const tables = seed([waiting(OTHER)]);
    expect((await post()).status).toBe(200);
    expect(tables.team_restart_requests).toHaveLength(2);
  });

  it('waits while this company already has a code on screen', async () => {
    seed([waiting(BOSS)]);
    expect((await post()).status).toBe(409);
  });
});
