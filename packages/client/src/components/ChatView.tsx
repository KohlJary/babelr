// SPDX-License-Identifier: MIT
import { useState, useEffect, useCallback, useRef, useReducer, createElement } from 'react';
import { VIEWS_CHANGED_EVENT } from '../session';
import type { ActorProfile, MessageWithAuthor, WsServerMessage } from '@babelr/shared';
import * as api from '../api';
import { useServers } from '../hooks/useServers';
import { useChannels } from '../hooks/useChannels';
import { useDMs } from '../hooks/useDMs';
import { ArrivalConsent } from './ArrivalConsent';
import { IntroOverlay } from '../house/IntroOverlay';
import { TutorialGuide } from '../tutorial/TutorialGuide';
import { loadHouse, maybeAutoplay, useHouseStore } from '../house/store';
import { useChat } from '../hooks/useChat';
import { useTranslationSettings } from '../hooks/useTranslationSettings';
import { useTranslation } from '../hooks/useTranslation';
import { useE2E } from '../hooks/useE2E';
import { useUnreadBadges } from '../hooks/useUnreadBadges';
import { ServerSidebar } from './ServerSidebar';
import { ChannelSidebar } from './ChannelSidebar';
import { PluginSidebarSlots } from '../plugins/PluginSidebarSlots';
import type { SidebarSlotHostContext } from '../plugins/sidebar-registry';
import { ChannelHeader } from './ChannelHeader';
import { MessageList } from './MessageList';
import { MessageInput } from './MessageInput';
import { DMConsentBar } from './DMConsentBar';
import { TapHint } from './TapHint';
import { MemberList } from './MemberList';
import { TypingIndicator } from './TypingIndicator';
import { GlossaryEditor } from './GlossaryEditor';
import { ThreadPanel } from './ThreadPanel';
import { CallView } from './CallView';
import { VoiceJoinBar } from './VoiceJoinBar';
import { EmbedSidebar } from './EmbedSidebar';
import { EmbedHostProvider } from './E';
import { SidePanel } from './SidePanel';
import { PhoneViewBar } from './PhoneViewBar';
import { useT } from '../i18n/I18nProvider';
import { VerificationBanner } from './VerificationBanner';
import { E2EKeyBanner } from './E2EKeyBanner';
import { LinkKeyPrompt } from './LinkKeyPrompt';
import { NewDeviceKey } from './NewDeviceKey';
import { PairingApproval } from './PairingApproval';
import { pendingLink } from '../crypto';
import { subscribeToPush } from '../push';
import type { EmbedNavCtx } from '../embeds/registry';
import { isDaemon, parseWikiRefs, type WikiRefKind } from '@babelr/shared';
import { getEmbed } from '../embeds/registry';
import { DaemonRoom, MemberHeader, useRoomOpen } from './DaemonRoom';
import { AgentPanelView, useAgentPanel } from './AgentPanel';
import { getView, listViews, type ViewHostContext, type ViewState } from '../views/registry';
import { useVoice } from '../hooks/useVoice';
import { useMembers } from '../hooks/useMembers';
import { usePresence } from '../hooks/usePresence';
import { useReactions } from '../hooks/useReactions';
import { useAgentStatus } from '../hooks/useAgentStatus';
import { useShellState } from '../shell/shellState';
import { parseRoute, pathFor, routeForShell, type Route } from '../shell/routes';
import { pluginOf } from '../plugins/catalog';
import {
  loadPluginCatalog,
  loadServerPlugins,
  shownHere,
  usePluginSettings,
} from '../plugins/plugin-settings';
import { useVoiceJoin } from '../hooks/useVoiceJoin';
import { usePins } from '../hooks/usePins';
import { useDmPreviews } from '../hooks/useDmPreviews';
import { RightColumn } from '../shell/RightColumn';
import { useMediaQuery, NARROW } from '../hooks/useMediaQuery';
import { ViewHostProvider } from '../shell/ViewHost';
import { ShellModals } from '../shell/ShellModals';
import { PinnedPanel } from './PinnedPanel';
import { FloatingVoice } from '../shell/FloatingVoice';

interface ChatViewProps {
  actor: ActorProfile;
  onLogout: () => void;
  onActorUpdate?: (actor: ActorProfile) => void;
}

export function ChatView({ actor, onLogout, onActorUpdate }: ChatViewProps) {
  const t = useT();

  useEffect(() => {
    void subscribeToPush();
  }, []);

  // What the shell shows (where you are, the right column, modals, the
  // drawer): one reducer, shell/shellState.ts.
  const [shell, shellActions] = useShellState();
  const {
    dmMode,
    activeViewId,
    viewState,
    drawerClosed,
    showMembers,
    membersSheet,
    showGlossary,
    showPins,
    embedSidebar,
    notice,
  } = shell;
  const {
    openView,
    closeView,
    landHouse,
    showMembersPanel,
    setDmMode,
    setActiveViewId,
    setViewState,
    setDrawerClosed,
    setShowMembers,
    setMembersSheet,
    setShowGlossary,
    setShowPins,
    setEmbedSidebar,
    setShowSearch,
    setShowCreateServer,
    setShowCreateChannel,
    setShowNewDM,
    setShowChannelInvite,
    setNotice,
  } = shellActions;
  // The link the app was opened with (shell/routes.ts): a daemon's page, a
  // DM, a view, a deck or an invite. Anything but home chooses the landing,
  // so neither the house nor a welcome takes the screen from it.
  const initialRoute = useRef<Route>(parseRoute(window.location.pathname, window.location.hash));
  const linked = initialRoute.current.kind !== 'home';
  // A plugin's isAvailable answer changed (e.g. Review has something
  // waiting): redraw the view list now, not on some later render.
  const [, bumpViews] = useReducer((n: number) => n + 1, 0);
  useEffect(() => {
    window.addEventListener(VIEWS_CHANGED_EVENT, bumpViews);
    return () => window.removeEventListener(VIEWS_CHANGED_EVENT, bumpViews);
  }, []);
  const [highlightMessageId, setHighlightMessageId] = useState<string | null>(null);
  // Which view fills the main pane (null: the conversation, header +
  // messages + input), with its free-form scratch state: shell state,
  // opened with openView and closed with closeView.
  // The House: members on the rail, the home view, and the intro on a first visit.
  const { house } = useHouseStore();
  // Set once a newcomer has been landed on her welcome messages, so the
  // house overview doesn't take the screen back from them.
  const landedOnMessages = useRef(false);
  useEffect(() => {
    // Everyone lands on the house, daemons or not (an empty house says what
    // to do next), unless a link or a welcome already chose the landing.
    const land = () => {
      if (linked || landedOnMessages.current) return;
      landHouse(); // only onto an empty screen
    };
    void loadHouse().then(land, land);
    void maybeAutoplay();
    const id = setInterval(() => void loadHouse(true), 60_000);
    return () => clearInterval(id);
  }, []);
  const voice = useVoice(actor.id);
  const [mutedChannels, setMutedChannels] = useState<Set<string>>(new Set());
  const openEmbedPreview = (kind: WikiRefKind, slug: string, serverSlug?: string) => {
    setEmbedSidebar({ kind, slug, serverSlug });
  };
  const navCtx: EmbedNavCtx = {
    selectChannel: (id) => {
      setDmMode(false);
      selectChannel(id);
      closeView();
    },
    openView,
    closeView,
  };
  const [threadMessageId, setThreadMessageId] = useState<string | null>(null);
  const [threadReplies, setThreadReplies] = useState<MessageWithAuthor[]>([]);
  const [threadLoading, setThreadLoading] = useState(false);

  const {
    servers,
    selectedServer,
    selectServer,
    createServer,
    joinServer,
    leaveServer,
    refreshServers,
  } = useServers();
  const { channels, selectedChannel, selectChannel, createChannel } = useChannels(
    dmMode ? null : (selectedServer?.id ?? null),
  );
  const {
    conversations,
    loading: dmsLoading,
    selectedDM,
    selectDM,
    startDM,
    accept,
    decline,
    leave,
    block,
  } = useDMs(actor.id, dmMode && !activeViewId);
  // Talk to a house member: open (or start) the DM and show it.
  const openDMWith = (actorId: string) => {
    void (async () => {
      setDmMode(true);
      await startDM(actorId);
      closeView();
      setDrawerClosed(true);
    })();
  };
  const e2e = useE2E();
  // A device without the account's key asks once how to bring it over (NewDeviceKey); after
  // "Not now", the slimmer E2EKeyBanner stays. A phone that opened a QR link asks for its code
  // instead (LinkKeyPrompt).
  const [newDevice, setNewDevice] = useState<'unset' | 'open' | 'closed'>('unset');
  useEffect(() => {
    if (e2e.keyState === 'missing' && newDevice === 'unset') {
      setNewDevice(pendingLink() ? 'closed' : 'open');
    }
  }, [e2e.keyState, newDevice]);
  // DM list previews, decrypted here (the sidebar never shows ciphertext).
  const dmPreviews = useDmPreviews(conversations, e2e, actor.id);
  // A newcomer the house welcomed lands on her messages, once the consent
  // screen (if any) is answered: the one welcome DM opened, or with several,
  // her DM list (the drawer, on a phone). Only while a welcome is still new
  // to her (unread, or no hello yet); after that the house overview is home.
  const [arrivalsSettled, setArrivalsSettled] = useState(false);
  const landingChecked = useRef(false);
  useEffect(() => {
    if (landingChecked.current || !arrivalsSettled || dmsLoading) return;
    landingChecked.current = true;
    if (linked) return;
    const fresh = conversations.filter((c) => c.welcome && (c.unread || !c.lastMessage));
    if (fresh.length === 0) return;
    landedOnMessages.current = true;
    setDmMode(true);
    setViewState({});
    if (fresh.length === 1) {
      setActiveViewId(null);
      selectDM(fresh[0].id);
      setDrawerClosed(true);
    } else {
      // The house overview stays in the main pane (desktop shows both);
      // on a phone the drawer opens over it on her messages.
      setActiveViewId((v) => v ?? 'house');
      setDrawerClosed(false);
    }
  }, [arrivalsSettled, dmsLoading, conversations, selectDM]);
  const {
    members,
    reload: reloadMembers,
    kick,
  } = useMembers(dmMode ? null : (selectedServer?.id ?? null));
  // Which plugins are on, for you and in the open server (Settings > Tools).
  usePluginSettings();
  useEffect(() => {
    void loadPluginCatalog();
  }, []);
  useEffect(() => {
    if (selectedServer?.id) void loadServerPlugins(selectedServer.id);
  }, [selectedServer?.id]);
  const { unreadCounts } = useUnreadBadges();
  const { presenceStatus } = usePresence(!!actor);
  const callerRole = members.find((m) => m.id === actor.id)?.role ?? 'member';

  const activeChannelId = dmMode ? (selectedDM?.id ?? null) : (selectedChannel?.id ?? null);
  // Who the composer offers for @mentions: the server's members, or the
  // DM's other participants.
  const mentionCandidates = (dmMode ? (selectedDM?.participants ?? []) : members).filter(
    (m) => m.id !== actor.id,
  );

  // Voice: a failed join is remembered against its channel (hooks/useVoiceJoin).
  const { voiceJoinError, joinVoice } = useVoiceJoin(voice, channels);

  // Pinned messages of the open conversation (hooks/usePins).
  const { pinnedIds, pinnedData, handlePin, handleUnpin } = usePins(activeChannelId);
  const jumpToMessage = useCallback((messageId: string) => {
    setShowPins(false);
    setHighlightMessageId(messageId);
    // Clear highlight after animation
    setTimeout(() => setHighlightMessageId(null), 2500);
  }, []);

  // Close the embed sidebar whenever the user switches channels or
  // servers — embed previews are contextual to where the user is.
  useEffect(() => {
    setEmbedSidebar(null);
  }, [selectedChannel?.id, selectedServer?.id, dmMode]);

  // Derive the DM recipient ID for E2E encryption
  const recipientId =
    dmMode && selectedDM ? (selectedDM.participants.find((p) => p.id !== actor.id)?.id ?? '') : '';

  // Ref-based forwarder so useChat can pipe WS events to useReactions
  // without a dependency cycle (useReactions needs messages from useChat).
  const extraWsRef = useRef<(msg: WsServerMessage) => void>(() => {});
  const stableExtraWs = useCallback((msg: WsServerMessage) => extraWsRef.current(msg), []);

  const {
    messages,
    loading,
    loadError,
    hasMore,
    connected,
    sendMessage,
    encryptForDM,
    decryptForDM,
    loadMore,
    typingUsers,
    notifyTyping,
    updateMessageContent,
    removeMessage,
  } = useChat(
    actor,
    activeChannelId,
    dmMode,
    dmMode && e2e.ready && recipientId ? { e2e, recipientId } : undefined,
    stableExtraWs,
    {
      channelName: dmMode ? undefined : selectedChannel?.name,
      serverName: dmMode ? undefined : selectedServer?.name,
    },
  );

  // A daemon shows you something (Kohl, 2026-11-23: "if I ask Eris about the
  // intro post project, she can just trigger the associated plugin to load into
  // the sidebar, it expands"): a new message from an agent, in the DM that's
  // open, carrying an embed this client knows opens it in the sidebar, grown to
  // half the window. Only messages that arrive after the DM was opened; history
  // never opens anything, and nor do people's messages.
  const openedAt = useRef<{ chan: string | null; at: number; seen: string | null }>({
    chan: null,
    at: 0,
    seen: null,
  });
  useEffect(() => {
    const o = openedAt.current;
    if (o.chan !== activeChannelId) {
      openedAt.current = { chan: activeChannelId, at: Date.now(), seen: null };
      return;
    }
    const newest = messages[messages.length - 1];
    if (!newest || newest.message.id === o.seen) return;
    o.seen = newest.message.id;
    if (!dmMode || newest.author.id === actor.id || !newest.author.kind) return;
    if (new Date(newest.message.published).getTime() < o.at) return;
    const ref = parseWikiRefs(newest.message.content ?? '').find((r) => getEmbed(r.kind));
    if (ref) setEmbedSidebar({ kind: ref.kind, slug: ref.slug, expand: true });
  }, [messages, activeChannelId, dmMode, actor.id]);

  // The daemon whose DM is open, if it's a daemon's: her room sits beside it.
  const roomPeer =
    dmMode && selectedDM
      ? (selectedDM.participants.find((p) => p.id !== actor.id && isDaemon(p)) ?? null)
      : null;
  const roomMember = roomPeer ? (house?.agents.find((a) => a.id === roomPeer.id) ?? null) : null;
  const [roomOpen, toggleRoom] = useRoomOpen(roomPeer?.preferredUsername ?? null);
  // An agent's own panel (Plans 45ef447c), if it shows you one: in a daemon's
  // room as a tab, beside any other agent's DM as its own slot.
  const dmAgent =
    dmMode && selectedDM && selectedDM.participants.length === 2
      ? (selectedDM.participants.find((p) => p.id !== actor.id && !!p.kind) ?? null)
      : null;
  const agentPanel = useAgentPanel(dmAgent?.id ?? null);
  const panelPeer = agentPanel && dmAgent && !roomPeer ? dmAgent : null;
  const [panelOpen, togglePanel] = useRoomOpen(
    panelPeer ? `panel.${panelPeer.preferredUsername}` : null,
  );
  // A view opens beside the chat, in the right-hand stack, when there's a
  // conversation to keep in view and the screen is wide enough for both. With
  // no conversation open (or the House home, or a narrow screen) it fills the
  // middle as before; ⤢ moves a side view to the middle, ⤡ back.
  const narrow = useMediaQuery(NARROW);
  const [viewExpanded, setViewExpanded] = useState(false);
  // Asked-for slots that may already be open (members): bring them to the front.
  const [stackFront, setStackFront] = useState({ id: '', seq: 0 });
  useEffect(() => setViewExpanded(false), [activeViewId]);
  const viewBeside =
    !!activeViewId && activeViewId !== 'house' && !narrow && !!activeChannelId && !viewExpanded;
  const viewInMain = !!activeViewId && !viewBeside;
  const activeView = activeViewId ? getView(activeViewId) : undefined;

  const {
    messageReactions,
    handleWsMessage: handleReactionWs,
    toggleReaction,
  } = useReactions(activeChannelId, actor.id, messages);
  const {
    agentStatuses,
    handleWsMessage: handleAgentStatusWs,
    retryAgentReply,
  } = useAgentStatus(activeChannelId, messages);
  extraWsRef.current = (msg) => {
    handleReactionWs(msg);
    handleAgentStatusWs(msg);
  };

  const { settings, updateSettings } = useTranslationSettings();
  const { translations, isTranslating } = useTranslation(messages, settings);

  // Load muted channels
  useEffect(() => {
    api.getMutedChannels().then((muted) => {
      setMutedChannels(new Set(Object.keys(muted)));
    });
  }, []);

  const handleToggleMute = useCallback(async (channelId: string, muted: boolean) => {
    await api.setMutePreference(channelId, 'channel', muted);
    setMutedChannels((prev) => {
      const next = new Set(prev);
      if (muted) next.add(channelId);
      else next.delete(channelId);
      return next;
    });
  }, []);

  // A success notice fades on its own; an error stays until dismissed.
  useEffect(() => {
    if (notice?.kind !== 'ok') return;
    const id = setTimeout(() => setNotice(null), 6000);
    return () => clearTimeout(id);
  }, [notice]);

  // A plugin opening one of its views from outside the view (an embed
  // card: [[deck:slug#3]] opens the deck at slide 3).
  useEffect(() => {
    const onOpen = (e: Event) => {
      const d = (e as CustomEvent<{ id?: unknown; state?: unknown }>).detail;
      if (typeof d?.id !== 'string' || !getView(d.id)) return;
      const state = d.state && typeof d.state === 'object' ? (d.state as ViewState) : {};
      openView(d.id, state);
    };
    window.addEventListener('babelr:open-view', onOpen);
    return () => window.removeEventListener('babelr:open-view', onOpen);
  }, []);

  // Links (shell/routes.ts). The route the app opened on is applied once;
  // after that the address bar follows the shell, and Back/Forward walk it.
  // A link only says where to look: the House, the DM, the view or the
  // invite each check who may see or use it.
  const pendingDM = useRef<string | null>(null);
  const routed = useRef(false);
  const replaceNext = useRef(true); // the landing replaces the entry it landed on
  const shellPath = useRef<string | null>(null); // where the shell is, as a path
  const applyRoute = (route: Route) => {
    switch (route.kind) {
      case 'home':
        closeView();
        setDmMode(false);
        return;
      case 'house':
        openView('house');
        return;
      case 'member':
        openView('house', { member: route.username });
        return;
      case 'dm':
        setDmMode(true);
        closeView();
        setDrawerClosed(true);
        pendingDM.current = route.dmId;
        selectDM(route.dmId);
        return;
      case 'deck':
        openView('deck', { slug: route.slug, n: route.n });
        return;
      case 'view': {
        if (getView(route.id)) {
          if (!shownHere(pluginOf('view', route.id), null)) {
            landHouse(); // you turned it off
            return;
          }
          openView(route.id, route.state);
          return;
        }
        // A plugin's view may not be registered yet: the house meanwhile,
        // then the view if it turns up.
        landHouse();
        const onViews = () => {
          if (!getView(route.id)) return;
          window.removeEventListener(VIEWS_CHANGED_EVENT, onViews);
          openView(route.id, route.state);
        };
        window.addEventListener(VIEWS_CHANGED_EVENT, onViews);
        setTimeout(() => window.removeEventListener(VIEWS_CHANGED_EVENT, onViews), 10_000);
        return;
      }
      case 'invite':
        window.history.replaceState(null, '', '/');
        api
          .joinViaInvite(route.code)
          .then(async (res) => {
            if (!res.ok) throw new Error('invite failed');
            // Land on the server that was just joined, without a reload.
            await refreshServers(res.server.id);
            setDmMode(false);
            setActiveViewId(null);
            setViewState({});
            setNotice({ kind: 'ok', text: t('invite.joined', { name: res.server.name }) });
          })
          .catch(() => {
            setNotice({ kind: 'error', text: t('invite.invalid') });
          });
        return;
    }
  };
  useEffect(() => {
    if (linked) applyRoute(initialRoute.current);
    routed.current = true;
    const onPop = () => {
      replaceNext.current = false;
      const route = parseRoute(window.location.pathname, window.location.hash);
      // A phone sheet's own history entry (useSheetBack) pops back to the
      // same place: nothing to change.
      if (pathFor(route) === shellPath.current) return;
      applyRoute(route);
    };
    window.addEventListener('popstate', onPop);
    return () => window.removeEventListener('popstate', onPop);
    // Runs once on mount: the link is the URL the app was opened with.
  }, []);
  // A linked DM is selected before the list loads; once it has, a DM that
  // isn't yours (or is gone) says so and goes home.
  useEffect(() => {
    const id = pendingDM.current;
    if (!id || dmsLoading) return;
    pendingDM.current = null;
    if (!conversations.some((c) => c.id === id)) {
      setNotice({ kind: 'error', text: t('route.dmMissing') });
      landHouse();
    }
  }, [dmsLoading, conversations]);
  const selectedDMId = selectedDM?.id ?? null;
  useEffect(() => {
    if (!routed.current || pendingDM.current) return;
    const path = pathFor(routeForShell({ dmMode, activeViewId, viewState, selectedDMId }));
    shellPath.current = path;
    const here = window.location.pathname + window.location.hash;
    if (path === here) return;
    if (replaceNext.current) window.history.replaceState(null, '', path);
    else window.history.pushState(null, '', path);
    replaceNext.current = false;
  }, [dmMode, activeViewId, viewState, selectedDMId]);

  // Initialize preferredLanguage from actor profile
  useEffect(() => {
    if (!localStorage.getItem('babelr:translation-settings')) {
      updateSettings({ preferredLanguage: actor.preferredLanguage });
    }
  }, [actor.preferredLanguage, updateSettings]);

  const openThread = useCallback(
    async (messageId: string) => {
      if (!activeChannelId) return;
      setThreadMessageId(messageId);
      setThreadLoading(true);
      try {
        const res = await api.getThreadReplies(activeChannelId, messageId);
        setThreadReplies(await decryptForDM(res.messages));
      } catch {
        setThreadReplies([]);
      } finally {
        setThreadLoading(false);
      }
    },
    [activeChannelId, decryptForDM],
  );

  const sendThreadReply = useCallback(
    async (content: string) => {
      if (!activeChannelId || !threadMessageId) return;
      // In a DM the reply is encrypted like any message (fresh IV).
      const out = await encryptForDM(content);
      await api.sendThreadReply(activeChannelId, threadMessageId, out.content, out.properties);
      // Reload thread
      const res = await api.getThreadReplies(activeChannelId, threadMessageId);
      setThreadReplies(await decryptForDM(res.messages));
    },
    [activeChannelId, threadMessageId, encryptForDM, decryptForDM],
  );

  const handleEditMessage = useCallback(
    async (messageId: string, content: string) => {
      if (!activeChannelId) return;
      // A DM edit is re-encrypted under a fresh IV; the server refuses
      // a reused one.
      try {
        const out = await encryptForDM(content);
        await api.editMessage(activeChannelId, messageId, out.content, out.properties);
        updateMessageContent(messageId, content);
      } catch (err) {
        alert(err instanceof Error ? err.message : String(err));
      }
    },
    [activeChannelId, updateMessageContent, encryptForDM],
  );

  const handleDeleteMessage = useCallback(
    async (messageId: string) => {
      if (!activeChannelId) return;
      await api.deleteMessage(activeChannelId, messageId);
      removeMessage(messageId);
    },
    [activeChannelId, removeMessage],
  );

  // Phones: a DM's Leave and Block, in the header's ⋯ (DMConsentBar keeps
  // its own ⋯ on wider screens, where the header has no menu).
  const dmMenuItems = (dm: NonNullable<typeof selectedDM>) => {
    const other = dm.participants.find((p) => p.id !== actor.id);
    const fail = (err: unknown) =>
      setNotice({ kind: 'error', text: err instanceof Error ? err.message : String(err) });
    return [
      {
        label: t('dm.leaveConversation'),
        onClick: () => {
          if (window.confirm(t('dm.confirmLeave'))) leave(dm.id).catch(fail);
        },
      },
      ...(other
        ? [
            {
              label: t('dm.blockName', { name: other.displayName ?? other.preferredUsername }),
              danger: true,
              onClick: () => {
                if (window.confirm(t('dm.confirmBlock', { name: other.preferredUsername }))) {
                  block(other.id).catch(fail);
                }
              },
            },
          ]
        : []),
    ];
  };

  // Derive header display name
  const headerName = dmMode
    ? selectedDM
      ? selectedDM.participants
          .filter((p) => p.id !== actor.id)
          .map((p) => p.displayName ?? p.preferredUsername)
          .join(', ')
      : 'Direct Messages'
    : selectedChannel
      ? `${selectedServer?.name ?? ''} > #${selectedChannel.name}`
      : (selectedServer?.name ?? '');

  // Intercept clicks on in-app wiki refs rendered as `<a href="#wiki/slug">`
  // so the browser doesn't try to navigate to a fragment, and instead
  // opens the embed sidebar with a wiki page preview. Only active when
  // a server is selected — wiki pages are server-scoped.
  useEffect(() => {
    if (!selectedServer || dmMode) return;
    const handler = (e: MouseEvent) => {
      const target = e.target as HTMLElement | null;
      const anchor = target?.closest?.('a[href^="#wiki/"]') as HTMLAnchorElement | null;
      if (!anchor) return;
      e.preventDefault();
      const slug = decodeURIComponent(anchor.getAttribute('href')!.slice('#wiki/'.length));
      setEmbedSidebar({ kind: 'page', slug });
    };
    document.addEventListener('click', handler);
    return () => document.removeEventListener('click', handler);
  }, [selectedServer, dmMode]);

  const closeThread = () => {
    setThreadMessageId(null);
    setThreadReplies([]);
  };
  const hideMembers = () => {
    setShowMembers(false);
    setMembersSheet(false);
  };

  // The one ViewHostContext: every view gets this as its host (and through
  // ViewHostProvider below), and every isAvailable check sees the same one.
  const viewHost: ViewHostContext = {
    actor,
    selectedServer: selectedServer ? { id: selectedServer.id, name: selectedServer.name } : null,
    callerRole,
    channels,
    navCtx,
    openEmbedPreview,
    closeView,
    onActorUpdate,
    startDM: openDMWith,
    openDrawer: () => setDrawerClosed(false),
    startConversation: () => setShowNewDM(true),
    findServers: () => setShowCreateServer('join'),
  };

  return (
    <EmbedHostProvider host={{ actor, onPreviewEmbed: openEmbedPreview }}>
      <ViewHostProvider host={viewHost}>
        {!actor.emailVerified && <VerificationBanner />}
        <LinkKeyPrompt e2e={e2e} />
        {newDevice === 'open' ? (
          <NewDeviceKey e2e={e2e} onDismiss={() => setNewDevice('closed')} />
        ) : (
          <E2EKeyBanner e2e={e2e} />
        )}
        <PairingApproval e2e={e2e} />
        {notice && (
          <div className={`app-notice app-notice-${notice.kind}`} role="status">
            <span className="app-notice-text">{notice.text}</span>
            <button
              type="button"
              className="app-notice-close"
              onClick={() => setNotice(null)}
              aria-label={t('common.close')}
            >
              &times;
            </button>
          </div>
        )}
        <ArrivalConsent onSettled={() => setArrivalsSettled(true)} />
        <div className={`app-layout ${drawerClosed ? 'drawer-closed' : ''}`}>
          <ServerSidebar
            servers={servers}
            selectedServerId={selectedServer?.id ?? null}
            dmMode={dmMode}
            onSelectServer={(id) => {
              // Show the server's highlighted channel, not whatever view
              // (the House overview, say) was open before.
              setDmMode(false);
              selectServer(id);
              closeView();
              setDrawerClosed(true);
            }}
            onSelectDMs={() => setDmMode(true)}
            houseActive={dmMode}
            houseMembers={house?.agents.filter(isDaemon) ?? []}
            onOpenHouse={(member) => {
              // The House is the DM home: a member's face opens your conversation
              // with her; the house itself opens on its overview until you pick one.
              const m = member ? house?.agents.find((a) => a.preferredUsername === member) : null;
              if (m) {
                openDMWith(m.id);
                return;
              }
              openView('house', {});
              setDrawerClosed(true);
            }}
            onCreateServer={() => setShowCreateServer('create')}
            onOpenManual={() => openView('manual')}
          />
          <ChannelSidebar
            mode={dmMode ? 'dms' : 'channels'}
            serverName={selectedServer?.name}
            serverTagline={selectedServer?.tagline}
            channels={channels}
            selectedChannelId={selectedChannel?.id ?? null}
            conversations={conversations}
            houseAgents={house?.agents ?? []}
            onTalkTo={openDMWith}
            dmPreviews={dmPreviews}
            selectedDMId={selectedDM?.id ?? null}
            actor={actor}
            unreadCounts={unreadCounts}
            onSelectChannel={(id) => {
              selectChannel(id);
              closeView();
              setDrawerClosed(true);
            }}
            onSelectDM={(id) => {
              selectDM(id);
              closeView();
              setDrawerClosed(true);
            }}
            onCreateChannel={() => setShowCreateChannel(true)}
            onNewDM={() => setShowNewDM(true)}
            onShowMembers={() => {
              // Members in front of the stack (on a narrow screen, as a sheet);
              // nothing else on the right closes.
              showMembersPanel();
              setStackFront((f) => ({ id: 'members', seq: f.seq + 1 }));
            }}
            onShowGlossary={() => setShowGlossary(true)}
            onShowServerSettings={
              ['owner', 'admin'].includes(callerRole)
                ? () => openView('server-settings')
                : undefined
            }
            mutedChannels={mutedChannels}
            onToggleMute={handleToggleMute}
            selectedChannelIsPrivate={!dmMode && selectedChannel?.isPrivate}
            onInviteToChannel={
              !dmMode && selectedChannel?.isPrivate ? () => setShowChannelInvite(true) : undefined
            }
            onShowFriends={dmMode ? () => openView('friends') : undefined}
            canManageChannels={!dmMode && ['owner', 'admin', 'moderator'].includes(callerRole)}
            onEditChannel={(channelId) => openView('channel-settings', { channelId })}
            onLeaveServer={
              !dmMode && selectedServer && callerRole !== 'owner'
                ? () => void leaveServer(selectedServer.id)
                : undefined
            }
            viewEntries={listViews()
              .filter((v) => {
                if (!v.isAvailable) return false;
                // A plugin's view, turned off by you or by this server.
                if (
                  !shownHere(pluginOf('view', v.id), dmMode ? null : (selectedServer?.id ?? null))
                )
                  return false;
                return v.isAvailable(viewHost);
              })
              .map((v) => ({ id: v.id, label: v.label, icon: v.icon, everywhere: v.everywhere }))}
            onOpenView={openView}
            onJoinVoice={joinVoice}
            activeVoiceChannelId={voice.state.channelId}
            serverDaemons={dmMode ? [] : members.filter((m) => isDaemon(m) && m.id !== actor.id)}
            onOpenTools={() => openView('tools')}
            pluginSlots={(() => {
              // In DMs too: a plugin's panel shows wherever its isAvailable says.
              const sidebarHost: SidebarSlotHostContext = {
                actor,
                selectedServerId: dmMode ? null : (selectedServer?.id ?? null),
                selectedServerName: dmMode ? null : (selectedServer?.name ?? null),
                channels: dmMode ? [] : channels,
                routeBase: '/api',
                openView,
              };
              return <PluginSidebarSlots host={sidebarHost} />;
            })()}
          />
          {!drawerClosed && (
            <button
              type="button"
              className="drawer-scrim"
              aria-label={t('channelHeader.closeDrawer')}
              onClick={() => setDrawerClosed(true)}
            />
          )}
          <div className="chat-panel">
            {viewInMain && activeViewId !== 'house' && (
              <PhoneViewBar onOpenDrawer={() => setDrawerClosed(false)} />
            )}
            {viewInMain && viewExpanded && !narrow && (
              <button
                type="button"
                className="view-place-toggle view-place-toggle-main"
                onClick={() => setViewExpanded(false)}
                title={t('rightStack.besideChat')}
              >
                ⤡ {t('rightStack.besideChat')}
              </button>
            )}
            {viewInMain &&
              activeView &&
              createElement(activeView.View, { host: viewHost, viewState })}
            {!viewInMain && (
              <>
                <ChannelHeader
                  channelName={headerName}
                  channelTopic={dmMode ? undefined : selectedChannel?.topic}
                  actor={actor}
                  connected={connected}
                  encrypted={dmMode && e2e.ready}
                  onLogout={onLogout}
                  onOpenSettings={() => openView('settings')}
                  onOpenProfile={() => openView('settings')}
                  onOpenDrawer={() => setDrawerClosed(false)}
                  onOpenMentions={() => openView('mentions')}
                  onOpenSearch={() => setShowSearch(true)}
                  onOpenPins={activeChannelId ? () => setShowPins((v) => !v) : undefined}
                  pinCount={pinnedIds.size || undefined}
                  unreadElsewhere={conversations.some(
                    (c) => (c.unread ?? 0) > 0 && !(dmMode && c.id === selectedDM?.id),
                  )}
                  menuItems={dmMode && selectedDM ? dmMenuItems(selectedDM) : undefined}
                  onOpenRoom={
                    roomPeer && !roomOpen
                      ? toggleRoom
                      : panelPeer && !panelOpen
                        ? togglePanel
                        : undefined
                  }
                  roomLabel={
                    roomPeer
                      ? t('channelHeader.roomOf', {
                          name: roomPeer.displayName ?? roomPeer.preferredUsername,
                        })
                      : panelPeer
                        ? t('channelHeader.panelOf', {
                            name: panelPeer.displayName ?? panelPeer.preferredUsername,
                          })
                        : undefined
                  }
                />
                {voice.state.channelId &&
                selectedChannel?.id === voice.state.channelId &&
                selectedChannel?.channelType === 'voice' ? (
                  <CallView
                    channelName={headerName}
                    actor={actor}
                    voice={voice.state}
                    chatId={selectedChannel.id}
                    translationSettings={settings}
                    onLeave={voice.leave}
                    onToggleMute={voice.toggleMute}
                    onToggleDeafen={voice.toggleDeafen}
                    onTogglePushToTalk={voice.togglePushToTalk}
                    onToggleVideo={voice.toggleVideo}
                    onToggleScreenShare={voice.toggleScreenShare}
                    onPeerVolume={voice.setPeerVolume}
                    getLocalVideoStream={voice.getLocalVideoStream}
                    getPeerVideoStream={voice.getPeerVideoStream}
                    getLocalScreenStream={voice.getLocalScreenStream}
                    getPeerScreenStream={voice.getPeerScreenStream}
                  />
                ) : (
                  <>
                    {dmMode && selectedDM && (
                      <DMConsentBar
                        dm={selectedDM}
                        actor={actor}
                        onAccept={accept}
                        onDecline={decline}
                        onLeave={leave}
                        onBlock={block}
                      />
                    )}
                    {roomMember && <MemberHeader m={roomMember} />}
                    {!dmMode && selectedChannel?.channelType === 'voice' && (
                      <VoiceJoinBar
                        voice={voice.state}
                        joinError={
                          voiceJoinError?.channelId === selectedChannel.id ? voiceJoinError : null
                        }
                        onJoin={() => joinVoice(selectedChannel.id)}
                      />
                    )}
                    {loadError && (
                      <div className="message-input-error" role="alert">
                        {loadError}
                      </div>
                    )}
                    <MessageList
                      messages={messages}
                      loading={loading}
                      hasMore={hasMore}
                      onLoadMore={loadMore}
                      translations={translations}
                      isTranslating={isTranslating}
                      actor={actor}
                      messageReactions={messageReactions}
                      onToggleReaction={toggleReaction}
                      agentStatuses={agentStatuses}
                      onRetryAgentReply={retryAgentReply}
                      onOpenThread={openThread}
                      onEditMessage={handleEditMessage}
                      onDeleteMessage={handleDeleteMessage}
                      onConvertToWikiPage={
                        !dmMode && selectedServer
                          ? (item) => {
                              // Use the first line as the proposed title, rest as content
                              const content = item.message.content;
                              const firstBreak = content.indexOf('\n');
                              const title =
                                firstBreak === -1
                                  ? content.slice(0, 120)
                                  : content.slice(0, firstBreak).slice(0, 120);
                              openView('wiki', { draft: { title, content } });
                            }
                          : undefined
                      }
                      onPreviewEmbed={openEmbedPreview}
                      callerRole={callerRole}
                      pinnedMessageIds={pinnedIds}
                      onPinMessage={(id) => void handlePin(id)}
                      onUnpinMessage={(id) => void handleUnpin(id)}
                      highlightMessageId={highlightMessageId}
                    />
                    <TypingIndicator users={typingUsers} />
                    {dmMode &&
                      selectedDM &&
                      (() => {
                        const other = selectedDM.participants.find((p) => p.id !== actor.id);
                        const lastReadAt = other?.uri ? selectedDM.readBy?.[other.uri] : undefined;
                        if (!lastReadAt || !messages.length) return null;
                        const latestOwn = [...messages]
                          .reverse()
                          .find((m) => m.author.id === actor.id);
                        if (!latestOwn) return null;
                        if (new Date(latestOwn.message.published) > new Date(lastReadAt))
                          return null;
                        const name = other?.displayName ?? other?.preferredUsername ?? 'them';
                        return <div className="dm-seen-indicator">Seen by {name}</div>;
                      })()}
                    <TapHint conversationId={activeChannelId} />
                    <MessageInput
                      onSend={sendMessage}
                      disabled={!activeChannelId || !connected}
                      onTyping={notifyTyping}
                      mentionCandidates={mentionCandidates}
                    />
                  </>
                )}
              </>
            )}
          </div>

          {/* === The right column: a stack; opening one thing closes nothing else === */}
          <RightColumn
            front={stackFront}
            fallback={
              roomPeer && !roomOpen
                ? () => (
                    <button
                      type="button"
                      className="daemon-room-rail"
                      onClick={toggleRoom}
                      title={`Open ${roomPeer.displayName ?? roomPeer.preferredUsername}'s room`}
                    >
                      🪶
                    </button>
                  )
                : panelPeer && !panelOpen
                  ? () => (
                      // Another agent's panel, closed: the same rail opens it again
                      // (the header button only shows on phones).
                      <button
                        type="button"
                        className="daemon-room-rail"
                        onClick={togglePanel}
                        title={t('channelHeader.panelOf', {
                          name: panelPeer.displayName ?? panelPeer.preferredUsername,
                        })}
                      >
                        ▤
                      </button>
                    )
                  : undefined
            }
            slots={[
              {
                // A view beside the chat (wide screens, with a conversation open).
                id: 'view',
                active: viewBeside && !!activeView,
                label: activeView?.label ?? '',
                wide: true,
                onClose: closeView,
                render: () => (
                  <div className="view-beside">
                    <button
                      type="button"
                      className="view-place-toggle"
                      onClick={() => setViewExpanded(true)}
                      title={t('rightStack.fillMiddle')}
                    >
                      ⤢ {t('rightStack.fillMiddle')}
                    </button>
                    {createElement(activeView!.View, { host: viewHost, viewState })}
                  </div>
                ),
              },
              {
                id: 'embed',
                active: !!embedSidebar,
                label: embedSidebar?.slug ?? t('rightStack.preview'),
                onClose: () => setEmbedSidebar(null),
                render: () => (
                  <EmbedSidebar
                    target={embedSidebar!}
                    actor={actor}
                    serverId={selectedServer?.id ?? null}
                    navCtx={navCtx}
                    onClose={() => setEmbedSidebar(null)}
                  />
                ),
              },
              {
                id: 'thread',
                active: !!threadMessageId,
                label: t('thread.title'),
                onClose: closeThread,
                render: () => (
                  <SidePanel title={t('thread.title')} onClose={closeThread} wide>
                    <ThreadPanel
                      parentMessage={messages.find((m) => m.message.id === threadMessageId)!}
                      replies={threadReplies}
                      loading={threadLoading}
                      onSendReply={sendThreadReply}
                      onClose={closeThread}
                    />
                  </SidePanel>
                ),
              },
              {
                id: 'glossary',
                active: showGlossary && !!activeChannelId,
                label: t('glossary.title'),
                onClose: () => setShowGlossary(false),
                render: () => (
                  <SidePanel title={t('glossary.title')} onClose={() => setShowGlossary(false)}>
                    <GlossaryEditor
                      channelId={activeChannelId!}
                      onClose={() => setShowGlossary(false)}
                    />
                  </SidePanel>
                ),
              },
              {
                id: 'pins',
                active: showPins && !!activeChannelId,
                label: t('pins.title'),
                onClose: () => setShowPins(false),
                render: () => (
                  <SidePanel title={t('pins.title')} onClose={() => setShowPins(false)}>
                    <PinnedPanel
                      pinned={pinnedData}
                      channelName={!dmMode ? selectedChannel?.name : undefined}
                      serverName={!dmMode ? selectedServer?.name : undefined}
                      onJump={jumpToMessage}
                      onUnpin={(id) => void handleUnpin(id)}
                    />
                  </SidePanel>
                ),
              },
              {
                // A daemon's room beside her DM (closed, the rail above opens it).
                id: 'room',
                active: !!roomPeer && roomOpen,
                label: roomPeer?.displayName ?? roomPeer?.preferredUsername ?? '',
                onClose: toggleRoom,
                render: () => (
                  <div className="daemon-room-wrap">
                    <button
                      type="button"
                      className="daemon-room-collapse"
                      onClick={toggleRoom}
                      title="Close her room"
                    >
                      <span className="daemon-room-collapse-icon">⟩</span>
                      <span className="daemon-room-collapse-label">
                        {t('channelHeader.backToConversation')}
                      </span>
                    </button>
                    <DaemonRoom
                      daemon={{
                        name: roomPeer!.preferredUsername,
                        label: roomPeer!.displayName ?? roomPeer!.preferredUsername,
                        avatarUrl: roomPeer!.avatarUrl,
                      }}
                      member={roomMember}
                      panel={agentPanel}
                      openView={openView}
                      openEmbed={(kind, slug) => setEmbedSidebar({ kind, slug, expand: true })}
                    />
                  </div>
                ),
              },
              {
                // Any other agent's panel beside its DM, when it shows you one.
                id: 'agent-panel',
                active: !!panelPeer && panelOpen,
                label: t('channelHeader.panelOf', {
                  name: panelPeer?.displayName ?? panelPeer?.preferredUsername ?? '',
                }),
                onClose: togglePanel,
                render: () => (
                  <SidePanel
                    title={
                      agentPanel?.title ??
                      t('channelHeader.panelOf', {
                        name: panelPeer!.displayName ?? panelPeer!.preferredUsername,
                      })
                    }
                    onClose={togglePanel}
                  >
                    <AgentPanelView panel={agentPanel!} />
                  </SidePanel>
                ),
              },
              {
                id: 'members',
                active: !!selectedServer && !dmMode && showMembers,
                label: t('members.title'),
                onClose: hideMembers,
                narrowHidden: !membersSheet,
                render: () => (
                  <SidePanel
                    title={t('members.title')}
                    onClose={hideMembers}
                    hiddenWhenNarrow={!membersSheet}
                  >
                    <MemberList
                      serverId={selectedServer!.id}
                      members={members}
                      actor={actor}
                      callerRole={callerRole}
                      presenceStatus={presenceStatus}
                      onKick={kick}
                      onClose={hideMembers}
                      onRolesChanged={reloadMembers}
                    />
                  </SidePanel>
                ),
              },
            ]}
          />

          <ShellModals
            shell={shell}
            actions={shellActions}
            hasServer={!!selectedServer}
            serverId={selectedServer?.id}
            activeChannelId={activeChannelId}
            createServer={createServer}
            joinServer={joinServer}
            refreshServers={refreshServers}
            createChannel={createChannel}
            startDM={startDM}
          />
          {/* The floating call widget, unless the full call view is showing. */}
          {voice.state.channelId &&
            !(
              !viewInMain &&
              selectedChannel?.id === voice.state.channelId &&
              selectedChannel?.channelType === 'voice'
            ) && <FloatingVoice voice={voice} actor={actor} channels={channels} />}
        </div>
        <IntroOverlay openView={openView} startDM={openDMWith} />
        <TutorialGuide
          showChat={() => {
            if (viewInMain) closeView();
          }}
        />
      </ViewHostProvider>
    </EmbedHostProvider>
  );
}
