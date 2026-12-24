// SPDX-License-Identifier: MIT
/**
 * How the service worker answers a page load (sw.ts). Network first, so a fresh deploy is what a
 * link opens: Kohl scanned a DM key QR on 2026-12-24, and the phone's worker served the precached
 * old index.html, whose bundle had no #link-key capture. The worker's own precached index.html
 * answers only when the network fails or takes longer than NAVIGATION_TIMEOUT_S, so the app still
 * opens offline, right after the first install, and that page always matches the precached bundle.
 */
import { NetworkOnly } from 'workbox-strategies';

export const NAVIGATION_TIMEOUT_S = 4;

/** Paths a page load can reach that aren't the app: the API, files, federation endpoints. */
export const NOT_APP = /^\/(api|uploads|files|\.well-known|ap|inbox|users|ws)(\/|$)/;

/** A page load of the app, not an API call, a file or a federation endpoint. */
export function isAppNavigation(
  request: Pick<Request, 'mode'>,
  url: Pick<URL, 'pathname'>,
): boolean {
  return request.mode === 'navigate' && !NOT_APP.test(url.pathname);
}

/** The network, then `fallback` (the precached index.html) when it fails or is too slow. */
export function navigationStrategy(fallback: () => Promise<Response | undefined>): NetworkOnly {
  return new NetworkOnly({
    networkTimeoutSeconds: NAVIGATION_TIMEOUT_S,
    plugins: [{ handlerDidError: async () => (await fallback()) ?? Response.error() }],
  });
}
