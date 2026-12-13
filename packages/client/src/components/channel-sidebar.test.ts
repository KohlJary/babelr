// SPDX-License-Identifier: MIT
import { describe, it, expect } from 'vitest';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import type { ActorProfile, ChannelView } from '@babelr/shared';
import { ChannelSidebar } from './ChannelSidebar';

const noop = () => {};
const base = {
  channels: [{ id: 'c1', name: 'general' } as ChannelView],
  selectedChannelId: null,
  conversations: [],
  selectedDMId: null,
  actor: { id: 'me' } as ActorProfile,
  onSelectChannel: noop,
  onSelectDM: noop,
  onCreateChannel: noop,
  onNewDM: noop,
  onShowMembers: noop,
  onShowGlossary: noop,
  onOpenTools: noop,
  viewEntries: [
    { id: 'calendar', label: 'Calendar', everywhere: true },
    { id: 'plans', label: 'Plans' },
  ],
  pluginSlots: createElement('div', { className: 'slot-probe' }),
};
const order = (html: string) =>
  [...html.matchAll(/sidebar-section-label[^>]*>(?:<span>)?([^<]+)/g)].map((m) => m[1]);

describe('the grouped sidebar', () => {
  it('in a server: Daemons, Channels, Tools, Admin', () => {
    const html = renderToStaticMarkup(
      createElement(ChannelSidebar, {
        ...base,
        mode: 'channels',
        serverDaemons: [{ id: 'd', preferredUsername: 'cass', displayName: 'Cass' }],
        onShowServerSettings: noop,
      }),
    );
    expect(order(html)).toEqual(['Daemons', 'Channels', 'Tools', 'Admin']);
    expect(html).toContain('All tools');
    expect(html).toContain('Plans');
    expect(html).toContain('slot-probe');
  });

  it('leaves out Daemons with none, and Admin without the right', () => {
    const html = renderToStaticMarkup(createElement(ChannelSidebar, { ...base, mode: 'channels' }));
    expect(order(html)).toEqual(['Channels', 'Tools']);
  });

  it('in DMs: Tools holds the views that work everywhere, and plugin panels too', () => {
    const html = renderToStaticMarkup(createElement(ChannelSidebar, { ...base, mode: 'dms' }));
    expect(order(html)).toContain('Tools');
    expect(html).toContain('Calendar');
    expect(html).not.toContain('Plans');
    expect(html).toContain('slot-probe');
  });
});
