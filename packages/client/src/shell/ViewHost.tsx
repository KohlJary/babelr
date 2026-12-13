// SPDX-License-Identifier: MIT
import { createContext, useContext, type ReactNode } from 'react';
import type { ViewHostContext } from '../views/registry';

/**
 * The one ViewHostContext the shell builds each render, given to every
 * view (as its `host` prop, and through this context for anything a view
 * renders deeper down), and to each view's isAvailable check.
 */
const Ctx = createContext<ViewHostContext | null>(null);

export function ViewHostProvider({
  host,
  children,
}: {
  host: ViewHostContext;
  children: ReactNode;
}) {
  return <Ctx.Provider value={host}>{children}</Ctx.Provider>;
}

/** The shell's view host, from inside a view's tree (null outside the shell). */
export function useViewHost(): ViewHostContext | null {
  return useContext(Ctx);
}
