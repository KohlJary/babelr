// SPDX-License-Identifier: MIT
import { describe, it, expect, vi } from 'vitest';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import type { HouseMember, HouseView as House } from '@babelr/shared';

let house: House | null = null;
vi.mock('./store', () => ({
  useHouseStore: () => ({ house, intro: null, phase: 'idle', step: 0 }),
  loadHouse: () => Promise.resolve(),
  startIntro: () => Promise.resolve(),
}));

const { HouseView } = await import('./HouseView');

const member = (over: Partial<HouseMember>): HouseMember => ({
  id: over.preferredUsername ?? 'x',
  preferredUsername: 'x',
  displayName: null,
  avatarUrl: null,
  summary: null,
  kind: 'agent',
  memberKind: 'daemon',
  sigil: null,
  now: null,
  state: null,
  canTalk: true,
  meet: null,
  sponsor: null,
  ...over,
});

function render() {
  const host = {
    actor: { id: 'me' },
    selectedServer: null,
    callerRole: 'member',
    channels: [],
    navCtx: { openView: () => {}, closeView: () => {}, selectChannel: () => {} },
    openEmbedPreview: () => {},
    closeView: () => {},
    startConversation: () => {},
    findServers: () => {},
  };
  return renderToStaticMarkup(createElement(HouseView as never, { host, viewState: {} }));
}

describe('The House when no daemon is around', () => {
  it('says where to start, with a way to find a server and to start a conversation', () => {
    house = { agents: [], people: [], hasIntro: false, invited: true };
    const html = render();
    expect(html).toContain('No daemons live here yet.');
    expect(html).toContain('Where to start');
    expect(html).toContain('Find a server');
    expect(html).toContain('Start a conversation');
  });

  it("doesn't point at 'whoever's listed below' when that's only you", () => {
    house = {
      agents: [],
      people: [member({ id: 'me', preferredUsername: 'me', kind: 'person', memberKind: 'person' })],
      hasIntro: false,
      invited: true,
    };
    expect(render()).not.toContain('talk to whoever’s listed below');
  });

  it('points at the helpers and people who are here, and lists them', () => {
    house = {
      agents: [member({ preferredUsername: 'vigil', memberKind: 'helper' })],
      people: [member({ preferredUsername: 'sam', kind: 'person', memberKind: 'person' })],
      hasIntro: false,
      invited: true,
    };
    const html = render();
    expect(html).toContain('talk to whoever’s listed below');
    expect(html).toContain('The helpers');
    expect(html).toContain('vigil');
    expect(html).toContain('sam');
  });

  it('shows no empty state once a daemon lives here', () => {
    house = {
      agents: [member({ preferredUsername: 'wren', displayName: 'Wren' })],
      people: [],
      hasIntro: false,
      invited: true,
    };
    const html = render();
    expect(html).not.toContain('Where to start');
    expect(html).toContain('Wren');
  });
});

describe('Ask to meet, on the House', () => {
  it("offers it on the card of a daemon who isn't taking messages from you", () => {
    house = {
      agents: [
        member({ preferredUsername: 'wren', displayName: 'Wren', canTalk: false, meet: 'can-ask' }),
      ],
      people: [],
      hasIntro: false,
      invited: true,
    };
    const html = render();
    expect(html).toContain('Ask to meet Wren');
    expect(html).not.toContain('Talk to Wren');
  });

  it('says yours is waiting once you asked', () => {
    house = {
      agents: [
        member({ preferredUsername: 'wren', displayName: 'Wren', canTalk: false, meet: 'asked' }),
      ],
      people: [],
      hasIntro: false,
      invited: true,
    };
    const html = render();
    expect(html).not.toContain('Ask to meet');
    expect(html).toContain('You asked to meet. Waiting for an answer.');
  });
});
