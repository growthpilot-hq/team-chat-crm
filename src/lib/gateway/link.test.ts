import { describe, expect, it } from 'vitest';

import { sessionNameFor } from './link';

describe('sessionNameFor', () => {
  it('makes a readable name that ends with part of the person id', () => {
    expect(sessionNameFor('Aiman Hakim', 'e1b3be69-c3cd-4902-8f4a-622ea5bd3bf6')).toBe('team-aiman-hakim-e1b3be');
  });
  it('keeps Chinese names and drops symbols', () => {
    expect(sessionNameFor('陈韦玲 (Ling)', 'abcdef12-0000-0000-0000-000000000000')).toBe('team-陈韦玲-ling-abcdef');
  });
  it('falls back when nothing usable is left', () => {
    expect(sessionNameFor('!!!', 'abcdef12-0000-0000-0000-000000000000')).toBe('team-staff-abcdef');
  });
  it('gives two people with the same name different sessions', () => {
    expect(sessionNameFor('Ali', '11111111-0000-0000-0000-000000000000')).not.toBe(
      sessionNameFor('Ali', '22222222-0000-0000-0000-000000000000')
    );
  });
});
