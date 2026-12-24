// SPDX-License-Identifier: MIT
/**
 * Keep the app the height of what's visible on a phone, so the room or DM header stays at the
 * top and the composer sits right above the keyboard.
 *
 * Android Chrome and Firefox do this from the viewport meta (interactive-widget=resizes-content):
 * the keyboard shrinks the layout viewport and 100dvh with it. iOS Safari ignores that, keeps the
 * page full height under the keyboard and scrolls the whole document to reach the focused input,
 * which pushes the header off the top. Here the visual viewport's height becomes --app-height
 * (used by .app-layout on phones) and any document scroll is put back to the top.
 */
type VV = Pick<VisualViewport, 'height' | 'addEventListener' | 'removeEventListener'>;
type Win = {
  visualViewport?: VV | null;
  scrollY: number;
  scrollTo: (x: number, y: number) => void;
  document: { documentElement: { style: Pick<CSSStyleDeclaration, 'setProperty'> } };
};

export function trackViewportHeight(win: Win = window as unknown as Win): () => void {
  const vv = win.visualViewport;
  if (!vv) return () => {};
  const apply = () => {
    win.document.documentElement.style.setProperty('--app-height', `${Math.round(vv.height)}px`);
    if (win.scrollY !== 0) win.scrollTo(0, 0);
  };
  apply();
  vv.addEventListener('resize', apply);
  vv.addEventListener('scroll', apply);
  return () => {
    vv.removeEventListener('resize', apply);
    vv.removeEventListener('scroll', apply);
  };
}
