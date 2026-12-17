import { describe, expect, it } from 'vitest';

import { COOLDOWN_MS, judgeChat, judgeNumber, newMemory } from './watchdog';

const T0 = 1_000_000_000_000;

describe('judgeChat', () => {
  it('leaves a healthy Team Chat alone and forgets earlier misses', () => {
    const m = newMemory();
    expect(judgeChat(m, { chatOk: false, outsideOk: true }, T0)).toBe('wait');
    expect(judgeChat(m, { chatOk: true, outsideOk: true }, T0 + 1)).toBe('fine');
    expect(judgeChat(m, { chatOk: false, outsideOk: true }, T0 + 2)).toBe('wait');
  });

  it('waits out an internet outage instead of restarting', () => {
    const m = newMemory();
    for (let i = 0; i < 5; i++) expect(judgeChat(m, { chatOk: false, outsideOk: false }, T0 + i)).toBe('internet-down');
    // The outage does not count against Team Chat once it is over.
    expect(judgeChat(m, { chatOk: false, outsideOk: true }, T0 + 10)).toBe('wait');
  });

  it('restarts after two bad checks in a row, then cools down', () => {
    const m = newMemory();
    expect(judgeChat(m, { chatOk: false, outsideOk: true }, T0)).toBe('wait');
    expect(judgeChat(m, { chatOk: false, outsideOk: true }, T0 + 120_000)).toBe('restart');
    judgeChat(m, { chatOk: false, outsideOk: true }, T0 + 240_000);
    expect(judgeChat(m, { chatOk: false, outsideOk: true }, T0 + 360_000)).toBe('cooling-down');
    // Still broken once the ten minutes are up: it acts again at once.
    expect(judgeChat(m, { chatOk: false, outsideOk: true }, T0 + COOLDOWN_MS + 400_000)).toBe('restart');
  });
});

describe('judgeNumber', () => {
  it('reconnects a number that stays offline, once per cooldown', () => {
    const m = newMemory();
    const off = { ready: false, outsideOk: true };
    expect(judgeNumber(m, 's1', off, T0)).toBe('wait');
    expect(judgeNumber(m, 's1', off, T0 + 120_000)).toBe('reconnect');
    judgeNumber(m, 's1', off, T0 + 240_000);
    expect(judgeNumber(m, 's1', off, T0 + 360_000)).toBe('cooling-down');
  });

  it('keeps each number on its own count and ignores outages', () => {
    const m = newMemory();
    expect(judgeNumber(m, 's1', { ready: false, outsideOk: true }, T0)).toBe('wait');
    expect(judgeNumber(m, 's2', { ready: true, outsideOk: true }, T0)).toBe('fine');
    expect(judgeNumber(m, 's1', { ready: false, outsideOk: false }, T0 + 1)).toBe('internet-down');
    expect(judgeNumber(m, 's1', { ready: true, outsideOk: true }, T0 + 2)).toBe('fine');
  });
});
