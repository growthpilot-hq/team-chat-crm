import { describe, expect, it } from 'vitest';

import { restartTargets } from './restart';

const tables: Record<string, Record<string, string>[]> = {
  profiles: [
    { user_id: 'boss', account_id: 'acme' },
    { user_id: 'aiman', account_id: 'acme' },
    { user_id: 'other-boss', account_id: 'globex' },
  ],
  team_numbers: [
    { session_id: 's-aiman', account_id: 'acme', user_id: 'aiman' },
    { session_id: 's-boss', account_id: 'acme', user_id: 'boss' },
    { session_id: 's-other', account_id: 'globex', user_id: 'other-boss' },
  ],
};

/** Applies the `column=eq.value` filters of a REST path. */
const rest = async (path: string) => {
  const [table, query] = path.split('?');
  const filters = [...new URLSearchParams(query)].filter(([, v]) => v.startsWith('eq.'));
  return tables[table].filter((row) => filters.every(([k, v]) => row[k] === v.slice(3)));
};

const sessions = async (who: string, everyone: boolean) =>
  (await restartTargets(rest, who, everyone)).map((n) => n.session_id);

describe('restartTargets', () => {
  it('gives a boss every number in their own company only', async () => {
    expect(await sessions('boss', true)).toEqual(['s-aiman', 's-boss']);
    expect(await sessions('other-boss', true)).toEqual(['s-other']);
  });

  it('gives staff only their own number', async () => {
    expect(await sessions('aiman', false)).toEqual(['s-aiman']);
  });

  it('gives nothing to someone with no company', async () => {
    expect(await sessions('gone', true)).toEqual([]);
  });
});
