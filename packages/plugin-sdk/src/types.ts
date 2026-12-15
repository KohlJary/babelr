// SPDX-License-Identifier: MIT
import type { FastifyInstance } from 'fastify';
import type { WikiRefKind } from '@babelr/shared';

/**
 * Plugin manifest — the contract a plugin exports so the Babelr runtime
 * knows what to load, register, and migrate.
 *
 * The manifest is the same on server and client. Each runtime pulls the
 * pieces it needs: the server calls `serverRoutes` and runs `migrations`;
 * the client runs `setupClient` to register embeds and views. Helper
 * fields like `id` / `name` / `version` are read by both.
 *
 * Plugins live in-tree at `packages/plugins/<id>/` during the validation
 * cycle (polls + project-management). npm-based distribution ships later
 * once the manifest format is frozen.
 */

export interface PluginManifest {
  /** Slug-style identifier. Used as the route prefix (/plugins/<id>/*),
   *  the table-name prefix (plugin_<id>_*), and the federation handler
   *  lookup key. Must match /^[a-z][a-z0-9-]*$/. */
  id: string;
  /** Human-readable display name for admin UI. */
  name: string;
  /** Semver. Changes here feed compatibility checks during distribution. */
  version: string;
  /** Optional longer description shown in admin UI. */
  description?: string;
  /** The Babelr versions this plugin is compatible with (semver range).
   *  The loader refuses to load a plugin whose range doesn't intersect
   *  the running Tower's version. */
  dependencies: {
    babelr: string;
  };

  /**
   * Server-side Fastify plugin. Called at Tower boot with a Fastify
   * instance already scoped to `/plugins/<id>` — register routes inside
   * without worrying about the prefix. Use `fastify.db` to read/write
   * your own tables (already namespaced via migrations).
   */
  serverRoutes?: (fastify: FastifyInstance) => Promise<void> | void;

  /**
   * Routes that may be called without logging in. Everything a plugin
   * mounts is closed by default: the loader wraps the plugin's scope
   * with a hook that answers 401 unless the caller has a local session.
   * List a route here to open it, as `'<METHOD> <path>'` with the path
   * relative to `/plugins/<id>` exactly as registered, e.g.
   * `'GET /ping'` or `'GET /items/:slug'`. A public GET also opens HEAD.
   *
   * The auto-mounted `/<kind>/by-slug/:slug` routes are not affected:
   * they always need a local session or a verified HTTP Signature
   * from a federated actor (see FederationHandlerContext.caller).
   */
  publicRoutes?: string[];

  /**
   * Schema migrations to run at Tower boot. Each migration gets a
   * namespaced transaction; table/index names should be prefixed
   * `plugin_<id>_` by convention. Migrations are applied in order and
   * tracked in plugin_migrations so they only run once.
   */
  migrations?: PluginMigration[];

  /**
   * Federation handlers. For each embed kind the plugin defines, a
   * `resolveBySlug(slug, ctx)` function returns the JSON shape the
   * embed's renderInline / renderPreview expects. Wired into
   * /embeds/resolve for cross-Tower fetches and /plugins/<id>/by-slug/
   * for same-Tower API consumers.
   */
  federationHandlers?: Record<string, FederationHandler>;

  /**
   * Inbox activity handlers. Called when the Tower's inbox receives an
   * AS2 activity whose object type matches a key in this map. The
   * plugin loader checks object.type (or an element of the type array,
   * for multi-typed objects) against the registered keys.
   *
   * This lets plugins receive federated objects without hard-coding
   * their types into the core inbox handler.
   */
  inboxHandlers?: Record<string, PluginInboxHandler>;

  /**
   * Client-side setup. Runs in the browser at app boot. Typically calls
   * registerEmbed() for each `[[kind:slug]]` the plugin contributes and
   * registerView() for each main-panel surface. Imperative on purpose:
   * matches the registry shape first-party kinds already use.
   *
   * The client-only parts of a plugin (React components, DOM logic)
   * must NOT be imported at the manifest's top level — the manifest is
   * loaded on the server too, where React isn't available. Use dynamic
   * imports inside setupClient instead.
   */
  setupClient?: (api: PluginClientApi) => Promise<void> | void;
}

export interface PluginMigration {
  /** Monotonically-increasing index within this plugin's migration set.
   *  Same contract as Drizzle Kit migrations but scoped per-plugin. */
  id: number;
  /** Short description for logs. */
  name: string;
  /** SQL to run, or a function taking a Postgres client if you need
   *  procedural logic. */
  up: string | ((sql: PluginSqlExecutor) => Promise<void>);
}

/**
 * Minimal SQL executor surface exposed to migrations. Kept generic so
 * the underlying driver (postgres.js today, something else tomorrow)
 * isn't baked into the plugin API.
 */
export type PluginSqlExecutor = (query: string, params?: unknown[]) => Promise<{ rows: unknown[] }>;

export interface FederationHandler {
  /** Given a slug (and optionally the requesting actor's URI), return
   *  the JSON shape the embed's renderPreview consumes. Return null if
   *  the item doesn't exist or the caller lacks permission — the
   *  caller gets a "locked" embed state. */
  resolveBySlug: (slug: string, ctx: FederationHandlerContext) => Promise<unknown | null>;
}

export interface PluginInboxHandler {
  handleCreate?: (ctx: InboxHandlerContext, objectData: Record<string, unknown>) => Promise<void>;
  handleUpdate?: (ctx: InboxHandlerContext, objectData: Record<string, unknown>) => Promise<void>;
  handleDelete?: (ctx: InboxHandlerContext, objectUri: string) => Promise<void>;
}

export interface InboxHandlerContext {
  fastify: FastifyInstance;
  remoteActor: {
    id: string;
    uri: string;
    type: string;
    local: boolean;
  };
}

/**
 * Who is calling a plugin. For a local session this is the logged-in
 * actor; for a federated by-slug request it is the remote actor whose
 * HTTP Signature verified.
 */
export interface PluginCaller {
  id: string;
  uri: string;
  local: boolean;
}

export interface FederationHandlerContext {
  /** ActivityPub URI of the caller. Always set when the handler is
   *  reached through the loader's by-slug route, which refuses
   *  callers it can't authenticate. Same as `caller.uri`. */
  callerUri?: string;
  /** The authenticated caller: a local session actor, or a federated
   *  actor with a verified HTTP Signature. Check it against the
   *  item's server with `canAccess(ctx.fastify, ctx.caller, serverId)`
   *  and return null on a miss, so the caller can't tell a locked
   *  item from a missing one. */
  caller?: PluginCaller;
  /** Fastify instance, so the handler can query the DB or call other
   *  internal helpers. */
  fastify: FastifyInstance;
}

/**
 * Surface handed to setupClient(). Mirrors the registries first-party
 * code already uses, so plugin authors write the same shape of
 * registration code as the built-in polls/wiki/calendar kinds will use
 * after the rewrite. The actual types come from the client's embed and
 * view registries — they're re-exported here for plugin authors.
 */
export interface ClientEmbedDefinition {
  kind: WikiRefKind | string;
  label: string;
  navigateLabel: string;
  /** React component function for the inline embed. SDK keeps the prop
   *  type loose (`unknown`) so plugins don't need to hard-depend on
   *  React's types; plugin authors import the stricter types from the
   *  client's public surface if they want full IntelliSense. */
  renderInline: (props: unknown) => unknown;
  /** React component function for the sidebar preview. */
  renderPreview: (props: unknown) => unknown;
  navigate: (args: { slug: string; serverSlug?: string }, ctx: unknown) => void;
}

export interface ClientViewDefinition {
  id: string;
  label: string;
  icon?: unknown;
  isAvailable?: (host: unknown) => boolean;
  /** Also listed in the DM sidebar, not only in a server's. */
  everywhere?: boolean;
  /** React component function for the view. Receives
   *  `{ host, viewState }` — the host's context bag plus the free-form
   *  per-view state the host persists. Plugin authors write normal
   *  function components; SDK mounts via createElement so hooks track
   *  against the component instance. */
  render: (props: { host: unknown; viewState: Record<string, unknown> }) => unknown;
}

export interface ClientSidebarSlotDefinition {
  id: string;
  /** React component. SDK keeps the prop type loose so plugin authors
   *  can import the stricter SidebarSlotHostContext from the client
   *  package if they want full IntelliSense. */
  Component: (props: { host: unknown }) => unknown;
  isAvailable?: (host: unknown) => boolean;
}

/**
 * A section of a daemon's room: the column beside her DM (Kohl, 2026-11-23:
 * "we've got the three panels, we know what we want to show, we know we want
 * extensibility for additional plugins"). `place: 'section'` renders inside
 * the column; `place: 'door'` is a button at its foot that opens something
 * bigger (a full view, via host.openView). A plugin decides per daemon whether
 * it has anything for her, and per viewer through its own audience gate.
 */
export interface ClientDaemonSectionDefinition {
  id: string;
  label: string;
  icon?: string;
  /** Lower comes first. */
  order?: number;
  place: 'section' | 'door';
  /** Whether this plugin has something for this daemon, for this viewer. */
  isAvailable?: (daemon: { name: string }) => boolean | Promise<boolean>;
  /** For a section: its body. Props are loose (SDK-wide convention): { daemon:
   *  { name, label }, routeBase, host: { openView, openEmbed, expand } }. */
  render?: (props: unknown) => unknown;
  /** For a door: what clicking it does. */
  open?: (props: unknown) => void;
}

export interface PluginClientApi {
  registerEmbed: (def: ClientEmbedDefinition) => void;
  registerView: (def: ClientViewDefinition) => void;
  /** Mount an arbitrary React component in the left sidebar's plugin
   *  slot area. The component owns its own state, buttons, modals,
   *  event wiring — the host just renders it. */
  registerSidebarSlot: (def: ClientSidebarSlotDefinition) => void;
  /** Add a section or a door to daemons' rooms (the column beside a daemon's DM). */
  registerDaemonSection?: (def: ClientDaemonSectionDefinition) => void;
  /** Base URL for this plugin's server-side routes — e.g.
   *  `/plugins/polls`. Plugin fetches should prepend it so they hit the
   *  right namespace regardless of where Babelr is mounted. */
  routeBase: string;
  /** DMs are end-to-end encrypted and the server refuses plaintext: a
   *  plugin that reads or writes one goes through the user's own keys
   *  here. `partnerId` is the other participant's actor id. */
  dm: {
    decrypt: (content: string, iv: string, partnerId: string) => Promise<string | null>;
    encrypt: (
      plaintext: string,
      partnerId: string,
    ) => Promise<{ content: string; properties: { encrypted: true; iv: string } }>;
  };
  /** Whether someone is signed in. setupClient runs at page load, before
   *  the session is known: a plugin that fetches to decide its own
   *  availability waits for this instead of fetching into a 401.
   *  `onChange` calls the listener now with the current value, then on
   *  every change; it returns an unsubscribe. */
  session?: {
    isSignedIn: () => boolean;
    onChange: (listener: (signedIn: boolean) => void) => () => void;
  };
  /** Tell the host an `isAvailable` answer changed, so the sidebar
   *  re-renders now rather than whenever something else redraws it. */
  availabilityChanged?: () => void;
  /** Host components a plugin can render. `ThingThread` is the thread on a
   *  `[[kind:slug]]` (made on first open): a full chat, members only. */
  components?: {
    ThingThread?: (props: {
      serverId: string;
      kind: string;
      slug: string;
      actor: unknown;
    }) => unknown;
  };
}
