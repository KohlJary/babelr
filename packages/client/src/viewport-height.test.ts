// SPDX-License-Identifier: MIT
import { describe, it, expect, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { trackViewportHeight } from './viewport-height';

function fakeWindow(height: number) {
  const handlers: Record<string, () => void> = {};
  const vv = {
    height,
    addEventListener: (t: string, f: () => void) => void (handlers[t] = f),
    removeEventListener: vi.fn(),
  };
  const props: Record<string, string> = {};
  const win = {
    visualViewport: vv,
    scrollY: 0,
    scrollTo: vi.fn((_x: number, y: number) => void (win.scrollY = y)),
    document: {
      documentElement: { style: { setProperty: (k: string, v: string) => void (props[k] = v) } },
    },
  };
  return { win, vv, handlers, props };
}

describe('a phone keyboard leaves the header at the top', () => {
  it('the app is the visible height, and follows the keyboard', () => {
    const { win, vv, handlers, props } = fakeWindow(740);
    trackViewportHeight(win as never);
    expect(props['--app-height']).toBe('740px');
    vv.height = 402.6; // keyboard up
    handlers.resize();
    expect(props['--app-height']).toBe('403px');
  });

  it('a page scroll iOS adds to reach the composer is put back', () => {
    const { win, handlers } = fakeWindow(740);
    trackViewportHeight(win as never);
    win.scrollY = 310;
    handlers.scroll();
    expect(win.scrollTo).toHaveBeenCalledWith(0, 0);
    expect(win.scrollY).toBe(0);
  });

  it('no visualViewport: nothing happens', () => {
    const { win } = fakeWindow(740);
    expect(() => trackViewportHeight({ ...win, visualViewport: null } as never)()).not.toThrow();
  });

  it('Android resizes the layout for the keyboard, and phones use the tracked height', () => {
    const html = readFileSync(resolve(__dirname, '../index.html'), 'utf8');
    expect(html).toMatch(/interactive-widget=resizes-content/);
    const css = readFileSync(resolve(__dirname, 'index.css'), 'utf8');
    expect(css).toMatch(/height: var\(--app-height, 100dvh\)/);
  });
});
