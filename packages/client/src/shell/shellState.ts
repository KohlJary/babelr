// SPDX-License-Identifier: MIT
import { useCallback, useMemo, useReducer, type SetStateAction } from 'react';
import type { EmbedSidebarTarget } from '../components/EmbedSidebar';
import type { ViewState } from '../views/registry';

/**
 * The shell's own state: where you are (DMs or a server, which view fills
 * the main pane), what's open on the right, which modal is up, and the
 * phone drawer. Data (servers, messages, members) lives in its hooks; this
 * is only what the shell shows. One reducer, so the rules that tie these
 * together live in one place:
 *
 * - opening the House means DMs (the House is the DM home);
 * - opening a view closes the phone drawer (the view takes the screen);
 * - landing on the House never replaces something already open.
 */
export interface ShellState {
  dmMode: boolean;
  /** The view filling the main pane; null is the conversation itself. */
  activeViewId: string | null;
  viewState: ViewState;
  /** Phones: the conversation list is a drawer. */
  drawerClosed: boolean;
  /** The members list, the default right panel on a server. */
  showMembers: boolean;
  /** At 1024px and below the members list is a sheet, shown only when asked for. */
  membersSheet: boolean;
  showGlossary: boolean;
  showPins: boolean;
  embedSidebar: EmbedSidebarTarget | null;
  showSearch: boolean;
  /** The server picker, and on which side: making one or finding one to join. */
  showCreateServer: false | 'create' | 'join';
  showCreateChannel: boolean;
  showNewDM: boolean;
  showChannelInvite: boolean;
  /** A one-line, dismissible notice (invite joined / failed). */
  notice: { kind: 'ok' | 'error'; text: string } | null;
}

export const initialShellState: ShellState = {
  dmMode: false,
  activeViewId: null,
  viewState: {},
  drawerClosed: false,
  showMembers: true,
  membersSheet: false,
  showGlossary: false,
  showPins: false,
  embedSidebar: null,
  showSearch: false,
  showCreateServer: false,
  showCreateChannel: false,
  showNewDM: false,
  showChannelInvite: false,
  notice: null,
};

type Field = keyof ShellState;

export type ShellAction =
  | { type: 'openView'; id: string; state?: ViewState }
  | { type: 'closeView' }
  /** The House, unless something is already open. */
  | { type: 'landHouse' }
  /** The members list in front: whatever sits before it on the right goes. */
  | { type: 'showMembers' }
  | { [K in Field]: { type: 'set'; field: K; value: SetStateAction<ShellState[K]> } }[Field];

function resolve<T>(value: SetStateAction<T>, prev: T): T {
  return typeof value === 'function' ? (value as (p: T) => T)(prev) : value;
}

export function shellReducer(s: ShellState, a: ShellAction): ShellState {
  switch (a.type) {
    case 'openView':
      return {
        ...s,
        activeViewId: a.id,
        viewState: a.state ?? {},
        drawerClosed: true,
        dmMode: a.id === 'house' ? true : s.dmMode,
      };
    case 'closeView':
      return { ...s, activeViewId: null, viewState: {} };
    case 'landHouse':
      if (s.activeViewId) return s;
      return { ...s, dmMode: true, activeViewId: 'house', viewState: {}, drawerClosed: true };
    case 'showMembers':
      return {
        ...s,
        embedSidebar: null,
        showGlossary: false,
        showPins: false,
        activeViewId: null,
        viewState: {},
        showMembers: true,
        membersSheet: true,
      };
    case 'set': {
      const next = resolve(a.value as SetStateAction<unknown>, s[a.field]);
      if (Object.is(next, s[a.field])) return s;
      const out = { ...s, [a.field]: next } as ShellState;
      // Whatever sets the view to the House sets DMs too.
      if (a.field === 'activeViewId' && next === 'house') out.dmMode = true;
      return out;
    }
  }
}

type Setter<K extends Field> = (value: SetStateAction<ShellState[K]>) => void;

/** The shell state, with named actions and a setter per field (so code that
 *  only flips one thing reads like useState, but goes through the reducer). */
export function useShellState() {
  const [state, dispatch] = useReducer(shellReducer, initialShellState);
  const set = useCallback(
    <K extends Field>(field: K): Setter<K> =>
      (value) =>
        dispatch({ type: 'set', field, value } as ShellAction),
    [],
  );
  const actions = useMemo(
    () => ({
      dispatch,
      openView: (id: string, viewState: ViewState = {}) =>
        dispatch({ type: 'openView', id, state: viewState }),
      closeView: () => dispatch({ type: 'closeView' }),
      landHouse: () => dispatch({ type: 'landHouse' }),
      showMembersPanel: () => dispatch({ type: 'showMembers' }),
      setDmMode: set('dmMode'),
      setActiveViewId: set('activeViewId'),
      setViewState: set('viewState'),
      setDrawerClosed: set('drawerClosed'),
      setShowMembers: set('showMembers'),
      setMembersSheet: set('membersSheet'),
      setShowGlossary: set('showGlossary'),
      setShowPins: set('showPins'),
      setEmbedSidebar: set('embedSidebar'),
      setShowSearch: set('showSearch'),
      setShowCreateServer: set('showCreateServer'),
      setShowCreateChannel: set('showCreateChannel'),
      setShowNewDM: set('showNewDM'),
      setShowChannelInvite: set('showChannelInvite'),
      setNotice: set('notice'),
    }),
    [set],
  );
  return [state, actions] as const;
}
