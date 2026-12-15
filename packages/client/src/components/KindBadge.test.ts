// SPDX-License-Identifier: MIT
import { describe, it, expect } from 'vitest';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import type { MessageWithAuthor } from '@babelr/shared';
import { AuthorKindBadge } from './KindBadge';

function row(
  kind: string | null,
  memberKind: string | null,
  properties: Record<string, unknown> = {},
) {
  return {
    author: { kind, memberKind } as unknown as MessageWithAuthor['author'],
    message: { properties } as unknown as MessageWithAuthor['message'],
  };
}

const html = (r: ReturnType<typeof row>, compact = false) =>
  renderToStaticMarkup(createElement(AuthorKindBadge, { ...r, compact }));

describe('the daemon badge on every row', () => {
  it('a daemon gets it on a compact row too, in the short form', () => {
    expect(html(row('agent', 'daemon'), true)).toContain('author-kind-badge-compact');
    expect(html(row('agent', 'daemon'))).not.toContain('author-kind-badge-compact');
    expect(html(row('agent', 'daemon'), true)).toContain('author-kind-daemon');
  });

  it('a person gets none, compact or not', () => {
    expect(html(row('person', null))).toBe('');
    expect(html(row(null, null), true)).toBe('');
  });

  it("the server's stamp on the message wins over the author's kind", () => {
    expect(html(row('person', null, { authorKind: 'agent' }))).toContain('author-kind-badge');
  });
});
