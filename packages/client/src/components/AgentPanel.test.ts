// SPDX-License-Identifier: MIT
import { describe, it, expect } from 'vitest';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import type { AgentPanel } from '@babelr/shared';
import { AgentPanelView } from './AgentPanel';

const html = (panel: AgentPanel) => renderToStaticMarkup(createElement(AgentPanelView, { panel }));

describe('AgentPanelView', () => {
  it('shows text, facts, lists and links as plain text', () => {
    const out = html({
      title: 'Today',
      updatedAt: '2026-12-16T12:00:00Z',
      sections: [
        {
          id: 'day',
          title: 'My day',
          blocks: [
            { type: 'text', text: '<b>not bold</b>' },
            { type: 'facts', items: [{ label: 'Mood', value: 'curious' }] },
            { type: 'list', items: ['one', 'two'] },
            { type: 'link', label: 'Letter', url: 'https://example.org/l' },
          ],
        },
      ],
    });
    expect(out).toContain('My day');
    expect(out).toContain('&lt;b&gt;not bold&lt;/b&gt;');
    expect(out).toContain('<dt>Mood</dt><dd>curious</dd>');
    expect(out).toContain('<li>two</li>');
    expect(out).toContain('href="https://example.org/l"');
    expect(out).toContain('rel="noopener noreferrer"');
  });

  it("drops a link that isn't http(s), even if one got past the server", () => {
    const out = html({
      title: null,
      updatedAt: '',
      sections: [
        {
          id: 'x',
          title: 'x',
          blocks: [{ type: 'link', label: 'bad', url: 'javascript:alert(1)' }],
        },
      ],
    });
    expect(out).not.toContain('javascript:');
    expect(out).not.toContain('bad');
  });
});
