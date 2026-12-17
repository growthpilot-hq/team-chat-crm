import { describe, expect, it } from 'vitest';

import { dueBucket, quickTime, setupPayload, STAGES, teamReport, toLocalInput } from './sales';

const NOW = new Date(2026, 11, 17, 14, 30);
const at = (days: number, hour = 10) => new Date(2026, 11, 17 + days, hour).toISOString();

describe('sales follow-up screens', () => {
  it('sorts a step into overdue, today or upcoming', () => {
    expect(dueBucket(at(0, 9), NOW)).toBe('overdue');
    expect(dueBucket(at(0, 18), NOW)).toBe('today');
    expect(dueBucket(at(1), NOW)).toBe('upcoming');
  });

  it('offers one-tap times', () => {
    expect(toLocalInput(quickTime('in_2_hours', NOW))).toBe('2026-12-17T16:30');
    expect(toLocalInput(quickTime('tomorrow', NOW))).toBe('2026-12-18T10:00');
    expect(toLocalInput(quickTime('next_week', NOW))).toBe('2026-12-24T10:00');
  });

  it('makes a stage and a tag for every stage, plus the flags', () => {
    const made = setupPayload((key) => key);
    expect(made.p_stages).toHaveLength(STAGES.length);
    expect(made.p_tags.map((t) => t.key)).toContain('flag:no_show');
    expect(new Set(made.p_tags.map((t) => t.key)).size).toBe(made.p_tags.length);
  });

  it('counts each salesman, with a show rate only once someone was due', () => {
    const [aiman, mei] = teamReport({
      people: [
        { id: 'a', name: 'Aiman' },
        { id: 'm', name: 'Mei' },
      ],
      leads: [
        { id: '1', assigned_to: 'a', status: 'open', stage_since: at(-1) },
        { id: '2', assigned_to: 'a', status: 'open', stage_since: at(-1) },
        { id: '3', assigned_to: 'a', status: 'won', stage_since: at(-1) },
        { id: '4', assigned_to: 'a', status: 'lost', stage_since: at(-40) },
      ],
      openTasks: [{ deal_id: '1', assigned_to: 'a', due_at: at(-1) }],
      doneTasks: [
        { assigned_to: 'a', done_at: at(-2) },
        { assigned_to: 'a', done_at: at(-40) },
      ],
      appointments: [
        { assigned_to: 'a', starts_at: at(-2), status: 'showed' },
        { assigned_to: 'a', starts_at: at(-3), status: 'no_show' },
        { assigned_to: 'a', starts_at: at(-4), status: 'no_show' },
        { assigned_to: 'a', starts_at: at(2), status: 'booked' },
      ],
      from: new Date(at(-7, 0)),
      now: NOW,
    });
    expect(aiman).toMatchObject({
      open: 2, overdue: 1, noNextStep: 1, followUps: 1, booked: 4, showed: 1, noShow: 2, won: 1, lost: 0, showRate: 33,
    });
    expect(mei).toMatchObject({ open: 0, showRate: null });
  });
});
