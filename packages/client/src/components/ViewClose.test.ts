// SPDX-License-Identifier: MIT
import { describe, it, expect } from 'vitest';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { MusicView } from '@babelr/plugin-music/client';
import { PanelView } from '@babelr/plugin-panel/client';
import { DaybookView } from '@babelr/plugin-daybook/client';
import { ArcadeView } from '@babelr/plugin-arcade/client';

// A plugin view filling the middle pane gets no close from the host (ChatView), so
// each must draw its own, even before its data has loaded.
const noop = () => undefined;
const render = (View: unknown) =>
  renderToStaticMarkup(createElement(View as never, { routeBase: '/plugins/x', onClose: noop }));

describe('plugin views close themselves', () => {
  it.each([
    ['Music', MusicView],
    ['Daemon panels', PanelView],
    ['Daybook', DaybookView],
    ['Arcade', ArcadeView],
  ])('%s has a Close button while loading', (_name, View) => {
    expect(render(View)).toMatch(/<button[^>]*>Close<\/button>/);
  });
});
