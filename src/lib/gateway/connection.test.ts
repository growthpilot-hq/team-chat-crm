import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { reconnectNumbers, scanState } from './connection';

const fetchMock = vi.fn();
const numbers = [{ session_id: 's1', label: 'Aiman' }];
const answer = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
const calls = () => fetchMock.mock.calls.map(([url, init]) => `${init?.method ?? 'GET'} ${new URL(url).pathname}`);

beforeEach(() => {
  vi.stubEnv('GATEWAY_URL', 'http://gw');
  vi.stubEnv('GATEWAY_API_KEY', 'k');
  vi.stubGlobal('fetch', fetchMock);
  fetchMock.mockReset();
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe('reconnectNumbers', () => {
  it('leaves a working number alone', async () => {
    fetchMock.mockResolvedValue(answer({ status: 'ready' }));
    expect(await reconnectNumbers(numbers)).toEqual([{ sessionId: 's1', label: 'Aiman', state: 'ready' }]);
    expect(calls()).toEqual(['GET /api/sessions/s1']);
  });

  it('starts a stopped number and waits until it is ready', async () => {
    fetchMock
      .mockResolvedValueOnce(answer({ status: 'disconnected' }))
      .mockResolvedValueOnce(answer({}, 201))
      .mockResolvedValueOnce(answer({ status: 'starting' }))
      .mockResolvedValueOnce(answer({ status: 'ready' }));
    expect(await reconnectNumbers(numbers, { pauseMs: 0 })).toEqual([{ sessionId: 's1', label: 'Aiman', state: 'ready' }]);
    expect(calls()[1]).toBe('POST /api/sessions/s1/start');
  });

  it('says when the number needs its QR code scanned again', async () => {
    fetchMock
      .mockResolvedValueOnce(answer({ status: 'disconnected' }))
      .mockResolvedValueOnce(answer({}, 201))
      .mockResolvedValueOnce(answer({ status: 'qr_ready' }));
    expect(await reconnectNumbers(numbers, { pauseMs: 0 })).toEqual([{ sessionId: 's1', label: 'Aiman', state: 'scan' }]);
  });

  it('reports a number still starting after the wait', async () => {
    fetchMock.mockImplementation(async (_url: string, init?: { method?: string }) =>
      init?.method === 'POST' ? answer({}, 201) : answer({ status: 'starting' })
    );
    expect(await reconnectNumbers(numbers, { tries: 2, pauseMs: 0 })).toEqual([{ sessionId: 's1', label: 'Aiman', state: 'waiting' }]);
  });

  it('fails when the gateway cannot be reached', async () => {
    fetchMock.mockRejectedValue(new TypeError('fetch failed'));
    await expect(reconnectNumbers(numbers)).rejects.toThrow();
  });
});

describe('scanState', () => {
  it('hands back the QR code when WhatsApp is waiting to be linked', async () => {
    fetchMock
      .mockResolvedValueOnce(answer({ status: 'qr_ready' }))
      .mockResolvedValueOnce(answer({ qrCode: 'data:image/png;base64,AAA' }));
    expect(await scanState('s1')).toEqual({ state: 'scan', qr: 'data:image/png;base64,AAA' });
  });

  it('starts a stopped number first, then waits for its code', async () => {
    fetchMock
      .mockResolvedValueOnce(answer({ status: 'disconnected' }))
      .mockResolvedValueOnce(answer({}, 201))
      .mockResolvedValueOnce(answer({ status: 'starting' }));
    expect(await scanState('s1')).toEqual({ state: 'waiting' });
    expect(calls()[1]).toBe('POST /api/sessions/s1/start');
  });

  it('says ready once linked', async () => {
    fetchMock.mockResolvedValueOnce(answer({ status: 'ready' }));
    expect(await scanState('s1')).toEqual({ state: 'ready' });
  });
});
