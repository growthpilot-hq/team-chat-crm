// Bring a staff number's WhatsApp connection back after it dropped.

import { gatewaySessionQr, gatewaySessionStatus, gatewayStartSession } from './client';

export interface NumberState {
  sessionId: string;
  label: string;
  /** ready: working. scan: needs its QR code scanned again. waiting: still starting. */
  state: 'ready' | 'scan' | 'waiting';
}

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Starts each session that is not running and waits briefly for it. A session
 * that is already working is left alone, so tapping the button never
 * disturbs a healthy number.
 */
export async function reconnectNumbers(
  numbers: { session_id: string; label: string | null }[],
  options: { tries?: number; pauseMs?: number } = {}
): Promise<NumberState[]> {
  const { tries = 8, pauseMs = 2500 } = options;
  return Promise.all(
    numbers.map(async (number): Promise<NumberState> => {
      const label = number.label || 'A staff number';
      let status = await gatewaySessionStatus(number.session_id);
      if (status !== 'ready') {
        await gatewayStartSession(number.session_id);
        for (let i = 0; i < tries && status !== 'ready' && status !== 'qr_ready'; i++) {
          await wait(pauseMs);
          status = await gatewaySessionStatus(number.session_id);
        }
      }
      return { sessionId: number.session_id, label, state: status === 'ready' ? 'ready' : status === 'qr_ready' ? 'scan' : 'waiting' };
    })
  );
}

export interface ScanState {
  state: 'ready' | 'scan' | 'waiting';
  /** The code to scan, when state is 'scan'. */
  qr?: string;
}

const STOPPED = ['created', 'disconnected', 'failed', 'stopped'];

/**
 * One quick look at a number that needs linking again. Starts it if it is
 * stopped, then hands back the QR code once WhatsApp shows one. The page asks
 * again every few seconds until the number is ready.
 */
export async function scanState(sessionId: string): Promise<ScanState> {
  let status = await gatewaySessionStatus(sessionId);
  if (status && STOPPED.includes(status)) {
    await gatewayStartSession(sessionId);
    status = await gatewaySessionStatus(sessionId);
  }
  if (status === 'ready') return { state: 'ready' };
  if (status === 'qr_ready') {
    const qr = await gatewaySessionQr(sessionId);
    if (qr) return { state: 'scan', qr };
  }
  return { state: 'waiting' };
}
