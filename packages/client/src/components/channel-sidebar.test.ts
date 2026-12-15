// SPDX-License-Identifier: MIT
import { describe, it, expect } from 'vitest';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import type { ActorProfile, ChannelView, HouseMember } from '@babelr/shared';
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
  it('in a server: People, Rooms, Things, Admin', () => {
    const html = renderToStaticMarkup(
      createElement(ChannelSidebar, {
        ...base,
        mode: 'channels',
        serverDaemons: [{ id: 'd', preferredUsername: 'cass', displayName: 'Cass' }],
        houseAgents: [
          {
            id: 'd',
            preferredUsername: 'cass',
            displayName: 'Cass',
            state: { state: 'working', model: 'haiku', at: '2026-12-14T20:00:00Z' },
          } as unknown as HouseMember,
        ],
        onShowServerSettings: noop,
      }),
    );
    expect(order(html)).toEqual(['People', 'Rooms', 'Things', 'Admin']);
    expect(html).toContain('member-state-working');
    expect(html).toContain('haiku');
    expect(html).toContain('All tools');
    expect(html).toContain('Plans');
    expect(html).toContain('slot-probe');
  });

  it('leaves out People with none, and Admin without the right', () => {
    const html = renderToStaticMarkup(createElement(ChannelSidebar, { ...base, mode: 'channels' }));
    expect(order(html)).toEqual(['Rooms', 'Things']);
  });

  it('in DMs: People first, each agent with its own word on its state', () => {
    const member = (id: string, memberKind: string, state: unknown) =>
      ({
        id,
        preferredUsername: id,
        displayName: id,
        memberKind,
        kind: 'agent',
        now: null,
        state,
      }) as unknown as HouseMember;
    const html = renderToStaticMarkup(
      createElement(ChannelSidebar, {
        ...base,
        mode: 'dms',
        houseAgents: [
          member('eris', 'daemon', { state: 'asleep', model: null, at: '2026-12-14T20:00:00Z' }),
          member('pip', 'helper', null),
        ],
      }),
    );
    expect(order(html)).toEqual(['People', 'Things']);
    expect(html).toContain('member-state-asleep');
    expect(html.indexOf('eris')).toBeLessThan(html.indexOf('pip'));
  });

  it('in DMs: Things holds the views that work everywhere, and plugin panels too', () => {
    const html = renderToStaticMarkup(createElement(ChannelSidebar, { ...base, mode: 'dms' }));
    expect(order(html)).toContain('Things');
    expect(html).toContain('Calendar');
    expect(html).not.toContain('Plans');
    expect(html).toContain('slot-probe');
  });
});
