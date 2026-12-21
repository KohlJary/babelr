// SPDX-License-Identifier: MIT
import { readFileSync } from 'node:fs';
import { describe, it, expect } from 'vitest';
import { HOUR_PX } from '@babelr/plugin-daybook/calendar';

// The week grid's hour lines and labels are drawn in daybook.css, and the
// blocks on them are placed in calendar.tsx by HOUR_PX. Before 5c2ba13b the
// CSS was a template string that read HOUR_PX itself; now it's a file, so
// this keeps the two from drifting apart. Whitespace is ignored.
describe('daybook.css', () => {
  const css = readFileSync(
    new URL('../../../plugins/daybook/daybook.css', import.meta.url),
    'utf8',
  ).replace(/\s+/g, '');

  it('draws an hour as HOUR_PX tall', () => {
    expect(css).toContain(`.dbk-wk-hoursdiv{height:${HOUR_PX}px;`);
    expect(css).toContain(
      `transparent${HOUR_PX - 1}px,var(--dbk-line)${HOUR_PX - 1}px,var(--dbk-line)${HOUR_PX}px)`,
    );
  });
});
