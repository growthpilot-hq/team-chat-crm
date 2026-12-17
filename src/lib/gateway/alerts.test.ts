import { beforeEach, afterEach, describe, expect, it, vi } from 'vitest';
import webpush from 'web-push';

import { alertStaff } from './alerts';
import { fakeDb } from './fake-db.test-helper';

vi.mock('web-push', () => ({ default: { sendNotification: vi.fn() } }));

const send = vi.mocked(webpush.sendNotification);
const team = () => [
  { user_id: 'boss', account_id: 'acme', account_role: 'owner' },
  { user_id: 'aiman', account_id: 'acme', account_role: 'agent' },
];

afterEach(() => vi.unstubAllEnvs());

describe('phone alerts', () => {
  beforeEach(() => {
    vi.stubEnv('VAPID_PUBLIC_KEY', 'pub');
    vi.stubEnv('VAPID_PRIVATE_KEY', 'priv');
    vi.stubEnv('VAPID_SUBJECT', 'mailto:ops@example.test');
    send.mockReset().mockResolvedValue({} as never);
  });
  const phones = () => [
    { endpoint: 'https://push/boss', user_id: 'boss', p256dh: 'k', auth: 'a' },
    { endpoint: 'https://push/aiman', user_id: 'aiman', p256dh: 'k', auth: 'a' },
    { endpoint: 'https://push/gone', user_id: 'left-the-company', p256dh: 'k', auth: 'a' },
  ];
  const alert = { title: 'Farah', body: 'Hi', url: '/inbox?c=t1', tag: 't1' };
  const sentTo = () => send.mock.calls.map((c) => c[0].endpoint);

  it('goes only to whoever holds the chat', async () => {
    const { db } = fakeDb({ profiles: team(), team_push_subscriptions: phones() });
    await alertStaff(db, 'acme', 'aiman', alert);
    expect(sentTo()).toEqual(['https://push/aiman']);
  });

  it('goes to the boss when nobody holds it', async () => {
    const { db } = fakeDb({ profiles: team(), team_push_subscriptions: phones() });
    await alertStaff(db, 'acme', null, alert);
    expect(sentTo()).toEqual(['https://push/boss']);
  });

  it('sends nothing to someone no longer on the team', async () => {
    const { db } = fakeDb({ profiles: team(), team_push_subscriptions: phones() });
    await alertStaff(db, 'acme', 'left-the-company', alert);
    expect(send).not.toHaveBeenCalled();
  });

  it('forgets a phone that stopped taking alerts', async () => {
    send.mockRejectedValue(Object.assign(new Error('gone'), { statusCode: 410 }));
    const { db, tables } = fakeDb({ profiles: team(), team_push_subscriptions: phones() });
    await alertStaff(db, 'acme', 'aiman', alert);
    expect(tables.team_push_subscriptions.map((p) => p.endpoint)).not.toContain('https://push/aiman');
  });
});
