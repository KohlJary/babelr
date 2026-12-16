// SPDX-License-Identifier: MIT
import { describe, it, expect } from 'vitest';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import type { ActorProfile } from '@babelr/shared';
import { WikiPanel } from './WikiPanel';

// The Manual is read-only on the server (nobody is a member of it), so its panel
// offers no writes: no New page, whatever role the caller has on the selected server.
const actor = { id: 'a1', preferredUsername: 'sam' } as unknown as ActorProfile;
const html = (isManual: boolean) =>
  renderToStaticMarkup(
    createElement(WikiPanel, {
      serverId: 's1',
      serverName: 'Server',
      callerRole: 'owner',
      actor,
      isManual,
      onClose: () => undefined,
    }),
  );

describe('WikiPanel in the Manual', () => {
  it('offers New page in a server wiki', () => {
    expect(html(false)).toContain('wiki-new-btn');
  });
  it('offers no New page in the Manual', () => {
    expect(html(true)).not.toContain('wiki-new-btn');
  });
});
