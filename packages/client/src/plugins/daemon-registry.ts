// SPDX-License-Identifier: MIT
import { useEffect, useMemo, useState, useSyncExternalStore } from 'react';

/**
 * The one door registry: everything a plugin hangs off a daemon. A
 * 'section' shows inside her room (beside your DM with her); a 'door'
 * opens onto something bigger (her music, her record) from her room and
 * from her card on the House. Plugins register through
 * PluginClientApi.registerDaemonSection; there is no other door list.
 *
 * isAvailable is usually a fetch (does she share this with you?), so the
 * answer is cached per door and daemon: the room, her card and her DM all
 * ask, and only the first asks the network. The cache clears when a door
 * registers or its plugin calls availabilityChanged, and answers expire
 * after AVAILABILITY_TTL_MS so a later yes from her shows up on its own.
 */

/** What a plugin hands a daemon section or door (see ClientDaemonSectionDefinition). */
export interface DaemonSectionProps {
  daemon: { name: string; label: string };
  routeBase: string;
  host: {
    openView: (id: string, state?: Record<string, unknown>) => void;
    /** Open an embed in the sidebar, grown to half the window. */
    openEmbed: (kind: string, slug: string) => void;
  };
}

export interface DaemonSectionDefinition {
  id: string;
  pluginId: string;
  label: string;
  icon?: string;
  order: number;
  place: 'section' | 'door';
  isAvailable?: (daemon: { name: string }) => boolean | Promise<boolean>;
  render?: (props: DaemonSectionProps) => unknown;
  open?: (props: DaemonSectionProps) => void;
  routeBase: string;
}
/** A door, in the registry's other sense (same thing, by the name it has on a card). */
export type DaemonDoor = DaemonSectionDefinition;

export const AVAILABILITY_TTL_MS = 5 * 60_000;

const sections = new Map<string, DaemonSectionDefinition>();
const listeners = new Set<() => void>();
let version = 0;

interface Answer {
  at: number;
  value: Promise<boolean>;
  /** Set once the answer is in, so a render can use it without waiting. */
  result?: boolean;
}
const answers = new Map<string, Answer>();

const keyOf = (def: { pluginId: string; id: string }) => `${def.pluginId}:${def.id}`;

function changed() {
  version++;
  for (const l of [...listeners]) l();
}

export function registerDaemonSection(def: DaemonSectionDefinition): void {
  sections.set(keyOf(def), def);
  for (const k of [...answers.keys()]) if (k.startsWith(`${keyOf(def)}@`)) answers.delete(k);
  changed();
}

export function listDaemonSections(): DaemonSectionDefinition[] {
  return [...sections.values()].sort((a, b) => a.order - b.order || a.label.localeCompare(b.label));
}

/** Re-render when doors register late or an answer may have changed. */
export function onDaemonSectionsChange(fn: () => void): () => void {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

/** A plugin's answers may have changed (or every plugin's): ask again. */
export function daemonAvailabilityChanged(pluginId?: string): void {
  for (const k of [...answers.keys()])
    if (!pluginId || k.startsWith(`${pluginId}:`)) answers.delete(k);
  changed();
}

/** Is this door open for this daemon (to you)? Cached; a throw is a no. */
export function isDoorAvailable(def: DaemonSectionDefinition, daemon: string): Promise<boolean> {
  const key = `${keyOf(def)}@${daemon}`;
  const hit = answers.get(key);
  if (hit && Date.now() - hit.at < AVAILABILITY_TTL_MS) return hit.value;
  const entry: Answer = { at: Date.now(), value: Promise.resolve(false) };
  entry.value = (async () => {
    let yes = false;
    try {
      yes = !!(await (def.isAvailable?.({ name: daemon }) ?? true));
    } catch {
      yes = false;
    }
    entry.result = yes;
    return yes;
  })();
  answers.set(key, entry);
  return entry.value;
}

/** The cached answer, if it's in and fresh (undefined: not asked yet). */
export function cachedDoorAnswer(
  def: DaemonSectionDefinition,
  daemon: string,
): boolean | undefined {
  const hit = answers.get(`${keyOf(def)}@${daemon}`);
  return hit && Date.now() - hit.at < AVAILABILITY_TTL_MS ? hit.result : undefined;
}

/** For tests. */
export function resetDaemonRegistry(): void {
  sections.clear();
  answers.clear();
  changed();
}

/**
 * The doors and sections open for a daemon, in order. `except` drops some
 * plugins (the ones you turned off in Settings > Tools); `place` asks only
 * about doors or only about sections.
 */
export function useDaemonDoors(
  daemon: string,
  except?: ReadonlySet<string>,
  place?: DaemonSectionDefinition['place'],
): DaemonSectionDefinition[] {
  const v = useSyncExternalStore(
    onDaemonSectionsChange,
    () => version,
    () => version,
  );
  const all = useMemo(() => listDaemonSections(), [v]);
  const wanted = useMemo(
    () => all.filter((s) => !except?.has(s.pluginId) && (!place || s.place === place)),
    [all, except, place],
  );
  // Answers for this daemon: cached ones at once, the rest when they come.
  const [asked, setAsked] = useState<{ daemon: string; v: number; keys: ReadonlySet<string> }>({
    daemon: '',
    v: -1,
    keys: new Set(),
  });
  // Ask again once answers expire, so a later yes from her shows up on its own.
  const [tick, setTick] = useState(0);
  useEffect(() => {
    const id = setInterval(() => setTick((n) => n + 1), AVAILABILITY_TTL_MS);
    return () => clearInterval(id);
  }, []);
  useEffect(() => {
    let live = true;
    void Promise.all(
      wanted.map(async (s) => ((await isDoorAvailable(s, daemon)) ? keyOf(s) : null)),
    ).then(
      (keys) =>
        live && setAsked({ daemon, v, keys: new Set(keys.filter((k): k is string => !!k)) }),
    );
    return () => {
      live = false;
    };
  }, [wanted, daemon, v, tick]);
  const fresh = asked.daemon === daemon && asked.v === v;
  return wanted.filter((s) =>
    fresh ? asked.keys.has(keyOf(s)) : cachedDoorAnswer(s, daemon) === true,
  );
}
