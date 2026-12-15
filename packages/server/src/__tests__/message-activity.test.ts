// SPDX-License-Identifier: MIT
import { describe, it, expect } from 'vitest';
import { sanitizeClientProperties } from '../message-provenance.ts';

describe('activity, the sender says (folded by clients)', () => {
  it('is kept as a mark, with a run id when it is a sane one', () => {
    expect(sanitizeClientProperties({ activity: true })).toEqual({ activity: {} });
    expect(sanitizeClientProperties({ activity: { run: 'sync:2026-12-14T20:40' } })).toEqual({
      activity: { run: 'sync:2026-12-14T20:40' },
    });
  });

  it('a run id that is not an id is dropped, the mark kept', () => {
    expect(sanitizeClientProperties({ activity: { run: '<script>' } })).toEqual({ activity: {} });
    expect(sanitizeClientProperties({ activity: { run: 'x'.repeat(65) } })).toEqual({
      activity: {},
    });
  });

  it('anything else is not activity', () => {
    expect(sanitizeClientProperties({ activity: 'yes' })).toEqual({});
    expect(sanitizeClientProperties({ activity: ['a'] })).toEqual({});
    expect(sanitizeClientProperties({})).toEqual({});
  });
});
