// Decides when the office-Mac helper should step in on its own. Pure, so it can be
// tested: the helper gathers what it saw and acts on the answer.

export interface Seen {
  /** This Team Chat answered and reached its database. */
  chatOk: boolean;
  /** The helper itself can reach the database, so the internet is up. */
  outsideOk: boolean;
}

export interface Memory {
  chatMisses: number;
  lastChatRestart: number;
  numberMisses: Record<string, number>;
  lastReconnect: Record<string, number>;
}

export const newMemory = (): Memory => ({ chatMisses: 0, lastChatRestart: 0, numberMisses: {}, lastReconnect: {} });

/** Two bad checks in a row, and not more than one restart every ten minutes. */
export const MISSES_BEFORE_ACTING = 2;
export const COOLDOWN_MS = 10 * 60_000;

export type ChatVerdict = 'fine' | 'internet-down' | 'wait' | 'cooling-down' | 'restart';

export function judgeChat(memory: Memory, seen: Seen, now: number): ChatVerdict {
  if (seen.chatOk) {
    memory.chatMisses = 0;
    return 'fine';
  }
  // Restarting Team Chat cannot fix an internet outage, so wait it out.
  if (!seen.outsideOk) return 'internet-down';
  memory.chatMisses += 1;
  if (memory.chatMisses < MISSES_BEFORE_ACTING) return 'wait';
  if (now - memory.lastChatRestart < COOLDOWN_MS) return 'cooling-down';
  memory.lastChatRestart = now;
  memory.chatMisses = 0;
  return 'restart';
}

export type NumberVerdict = 'fine' | 'internet-down' | 'wait' | 'cooling-down' | 'reconnect';

/** A WhatsApp number that stays offline while the internet is fine gets reconnected. */
export function judgeNumber(
  memory: Memory,
  sessionId: string,
  seen: { ready: boolean; outsideOk: boolean },
  now: number
): NumberVerdict {
  if (seen.ready) {
    memory.numberMisses[sessionId] = 0;
    return 'fine';
  }
  if (!seen.outsideOk) return 'internet-down';
  memory.numberMisses[sessionId] = (memory.numberMisses[sessionId] ?? 0) + 1;
  if (memory.numberMisses[sessionId] < MISSES_BEFORE_ACTING) return 'wait';
  if (now - (memory.lastReconnect[sessionId] ?? 0) < COOLDOWN_MS) return 'cooling-down';
  memory.lastReconnect[sessionId] = now;
  memory.numberMisses[sessionId] = 0;
  return 'reconnect';
}
