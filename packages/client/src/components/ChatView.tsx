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
import { SearchPanel } from './SearchPanel';
import { MessageList } from './MessageList';
import { MessageInput } from './MessageInput';
import { CreateServerModal } from './CreateServerModal';
import { CreateChannelModal } from './CreateChannelModal';
import { NewDMModal } from './NewDMModal';
import { DMConsentBar } from './DMConsentBar';
import { TapHint } from './TapHint';
import { MemberList } from './MemberList';
import { TypingIndicator } from './TypingIndicator';
import { GlossaryEditor } from './GlossaryEditor';
import { ThreadPanel } from './ThreadPanel';
import { ChannelInviteModal } from './ChannelInviteModal';
import { VoicePanel } from './VoicePanel';
import { CallView } from './CallView';
import { VoiceJoinBar } from './VoiceJoinBar';
import { EmbedSidebar, type EmbedSidebarTarget } from './EmbedSidebar';
import { EmbedHostProvider } from './E';
import { SidePanel } from './SidePanel';
import { PhoneViewBar } from './PhoneViewBar';
import { useT } from '../i18n/I18nProvider';
import { VerificationBanner } from './VerificationBanner';
import { subscribeToPush } from '../push';
import type { EmbedNavCtx } from '../embeds/registry';
import { isDaemon, parseWikiRefs, type WikiRefKind } from '@babelr/shared';
import { getEmbed } from '../embeds/registry';
import { DaemonRoom, MemberHeader, useRoomOpen } from './DaemonRoom';
import { getView, listViews, type ViewHostContext, type ViewState } from '../views/registry';
import { useVoice, type UseVoiceState } from '../hooks/useVoice';
import { useMembers } from '../hooks/useMembers';
import { usePresence } from '../hooks/usePresence';
import { useReactions } from '../hooks/useReactions';
import { useAgentStatus } from '../hooks/useAgentStatus';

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

  const [dmMode, setDmMode] = useState(false);
  // Open, and on which side: making a server or finding one to join.
  const [showCreateServer, setShowCreateServer] = useState<false | 'create' | 'join'>(false);
  const [showCreateChannel, setShowCreateChannel] = useState(false);
  const [showNewDM, setShowNewDM] = useState(false);
  const [showGlossary, setShowGlossary] = useState(false);
  const [showPins, setShowPins] = useState(false);
  // The members list is the default right panel on a server; its × hides
  // it and the sidebar's Members button brings it back.
  const [showMembers, setShowMembers] = useState(true);
  // A one-line, dismissible notice (invite joined / invite failed) in place
  // of a browser alert.
  const [notice, setNotice] = useState<{ kind: 'ok' | 'error'; text: string } | null>(null);
  // Set while an /invite/ link is being handled, so the house home doesn't
  // take over the landing from the server that was just joined.
  const inviteLanding = useRef(/^\/invite\/\w+$/.test(window.location.pathname));
  // A /deck/<slug> link: the deck is where they meant to land.
  const deckLink = useRef(
    window.location.pathname.match(/^\/deck\/([a-z0-9][a-z0-9-]{0,63})(?:\/(\d{1,3}))?\/?$/),
  );
  const [showSearch, setShowSearch] = useState(false);
  // A plugin's isAvailable answer changed (e.g. Review has something
  // waiting): redraw the view list now, not on some later render.
  const [, bumpViews] = useReducer((n: number) => n + 1, 0);
  useEffect(() => {
    window.addEventListener(VIEWS_CHANGED_EVENT, bumpViews);
    return () => window.removeEventListener(VIEWS_CHANGED_EVENT, bumpViews);
  }, []);
  const [showChannelInvite, setShowChannelInvite] = useState(false);
  const [highlightMessageId, setHighlightMessageId] = useState<string | null>(null);
  // Which primary view fills the chat panel area. 'chat' is the
  // default — messages + input. 'calendar' and 'wiki' replace the
  // chat with the respective content surface, matching how Discord
  // renders its Events and Server Discovery tabs as primary
  // content rather than modal overlays. Channel selection or DM
  // selection implicitly resets this to 'chat'.
  // Main-panel view routing. Null = the chat default (channel header +
  // message list + input). Otherwise the host dispatches to whichever
  // view is registered with this id; per-view scratch state goes in
  // `viewState` (free-form so plugin authors can store anything).
  const [activeViewId, setActiveViewId] = useState<string | null>(null);
  const [viewState, setViewState] = useState<ViewState>({});
  const openView = (id: string, state: ViewState = {}) => {
    // The House is the DM home: whatever opens it, the sidebar shows DMs.
    if (id === 'house') setDmMode(true);
    setActiveViewId(id);
    setViewState(state);
    // Phones: a view opened from the drawer takes the screen.
    setDrawerClosed(true);
  };
  const closeView = () => {
    setActiveViewId(null);
    setViewState({});
  };
  // The House: members on the rail, the home view, and the intro on a first visit.
  const { house } = useHouseStore();
  // Set once a newcomer has been landed on her welcome messages, so the
  // house overview doesn't take the screen back from them.
  const landedOnMessages = useRef(false);
  // What's open now, for effects that only take over an empty screen.
  const activeViewRef = useRef(activeViewId);
  activeViewRef.current = activeViewId;
  useEffect(() => {
    // Everyone lands on the house, daemons or not (an empty house says what
    // to do next), unless a link or a welcome already chose the landing.
    const land = () => {
      if (
        inviteLanding.current ||
        deckLink.current ||
        landedOnMessages.current ||
        activeViewRef.current
      )
        return;
      setDmMode(true);
      setActiveViewId('house');
      setDrawerClosed(true);
    };
    void loadHouse().then(land, land);
    void maybeAutoplay();
    const id = setInterval(() => void loadHouse(true), 60_000);
    return () => clearInterval(id);
  }, []);
  const voice = useVoice(actor.id);
  const [mutedChannels, setMutedChannels] = useState<Set<string>>(new Set());
  const [embedSidebar, setEmbedSidebar] = useState<EmbedSidebarTarget | null>(null);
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
  // Phones: the conversation list is a drawer; picking a conversation closes it.
  const [drawerClosed, setDrawerClosed] = useState(false);
  // A newcomer the house welcomed lands on her messages, once the consent
  // screen (if any) is answered: the one welcome DM opened, or with several,
  // her DM list (the drawer, on a phone). Only while a welcome is still new
  // to her (unread, or no hello yet); after that the house overview is home.
  const [arrivalsSettled, setArrivalsSettled] = useState(false);
  const landingChecked = useRef(false);
  useEffect(() => {
    if (landingChecked.current || !arrivalsSettled || dmsLoading) return;
    landingChecked.current = true;
    if (deckLink.current) return;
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
  // At 1024px and below the members list is a sheet, shown only when asked for.
  const [membersSheet, setMembersSheet] = useState(false);
  // DM list previews, decrypted here (the sidebar never shows ciphertext).
  const [dmPreviews, setDmPreviews] = useState<Record<string, string>>({});
  const {
    members,
    reload: reloadMembers,
    kick,
  } = useMembers(dmMode ? null : (selectedServer?.id ?? null));
  const { unreadCounts } = useUnreadBadges();
  const { presenceStatus } = usePresence(!!actor);
  const callerRole = members.find((m) => m.id === actor.id)?.role ?? 'member';

  const activeChannelId = dmMode ? (selectedDM?.id ?? null) : (selectedChannel?.id ?? null);
  // Who the composer offers for @mentions: the server's members, or the
  // DM's other participants.
  const mentionCandidates = (dmMode ? (selectedDM?.participants ?? []) : members).filter(
    (m) => m.id !== actor.id,
  );

  // Voice: a join that fails (no mic, no permission, a server error) is
  // remembered against its channel so the channel can say why and offer
  // a retry (FINDINGS #68).
  const [voiceJoinError, setVoiceJoinError] = useState<{
    channelId: string;
    message: string;
    kind?: UseVoiceState['errorKind'];
  } | null>(null);
  const voiceJoinTargetRef = useRef<string | null>(null);
  const joinVoice = (channelId: string) => {
    if (voice.state.channelId === channelId) return;
    if (voice.state.channelId) voice.leave();
    const ch = channels.find((c) => c.id === channelId);
    voiceJoinTargetRef.current = channelId;
    setVoiceJoinError(null);
    voice.join(channelId, ch?.uri).catch((err: unknown) => {
      // A later step threw (socket, timeout, SFU): leave cleanly.
      voice.leave();
      setVoiceJoinError({
        channelId,
        message: err instanceof Error ? err.message : String(err),
      });
    });
  };
  useEffect(() => {
    const target = voiceJoinTargetRef.current;
    if (voice.state.status === 'error' && voice.state.error && target) {
      setVoiceJoinError({
        channelId: target,
        message: voice.state.error,
        kind: voice.state.errorKind,
      });
    }
  }, [voice.state.status, voice.state.error, voice.state.errorKind]);

  // Pinned messages
  const [pinnedIds, setPinnedIds] = useState<Set<string>>(new Set());
  const [pinnedData, setPinnedData] = useState<MessageWithAuthor[]>([]);
  const reloadPins = useCallback(() => {
    if (!activeChannelId) {
      setPinnedIds(new Set());
      setPinnedData([]);
      return;
    }
    api
      .getPins(activeChannelId)
      .then((res) => {
        const pinItems = res.pins as Array<{
          pin: unknown;
          message: import('@babelr/shared').MessageView;
          author: import('@babelr/shared').AuthorView;
        }>;
        setPinnedIds(new Set(pinItems.map((p) => p.message.id)));
        setPinnedData(pinItems.map((p) => ({ message: p.message, author: p.author })));
      })
      .catch(() => {});
  }, [activeChannelId]);
  useEffect(() => {
    reloadPins();
  }, [reloadPins]);
  // Real-time pin sync via WS
  useEffect(() => {
    if (!activeChannelId) return;
    const handler = (e: Event) => {
      const msg = (e as CustomEvent).detail as { type: string; payload: { channelId: string } };
      if (
        (msg.type === 'pin:add' || msg.type === 'pin:remove') &&
        msg.payload.channelId === activeChannelId
      ) {
        reloadPins();
      }
    };
    window.addEventListener('babelr:ws', handler);
    return () => window.removeEventListener('babelr:ws', handler);
  }, [activeChannelId, reloadPins]);

  const handlePin = useCallback(
    async (messageId: string) => {
      if (!activeChannelId) return;
      await api.pinMessage(activeChannelId, messageId);
      setPinnedIds((prev) => new Set([...prev, messageId]));
    },
    [activeChannelId],
  );
  const jumpToMessage = useCallback((messageId: string) => {
    setShowPins(false);
    setHighlightMessageId(messageId);
    // Clear highlight after animation
    setTimeout(() => setHighlightMessageId(null), 2500);
  }, []);

  const handleUnpin = useCallback(
    async (messageId: string) => {
      if (!activeChannelId) return;
      await api.unpinMessage(activeChannelId, messageId);
      setPinnedIds((prev) => {
        const next = new Set(prev);
        next.delete(messageId);
        return next;
      });
    },
    [activeChannelId],
  );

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

  // Handle invite links (/invite/:code)
  useEffect(() => {
    const path = window.location.pathname;
    const match = path.match(/^\/invite\/(\w+)$/);
    if (match) {
      const code = match[1];
      window.history.replaceState(null, '', '/');
      api
        .joinViaInvite(code)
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
    }
    // Runs once on mount: the invite is in the URL the app was opened with.
  }, []);

  // A plugin opening one of its views from outside the view (an embed
  // card: [[deck:slug#3]] opens the deck at slide 3).
  useEffect(() => {
    const onOpen = (e: Event) => {
      const d = (e as CustomEvent<{ id?: unknown; state?: unknown }>).detail;
      if (typeof d?.id !== 'string' || !getView(d.id)) return;
      const state = d.state && typeof d.state === 'object' ? (d.state as ViewState) : {};
      setActiveViewId(d.id);
      setViewState(state);
      setDrawerClosed(true);
    };
    window.addEventListener('babelr:open-view', onOpen);
    return () => window.removeEventListener('babelr:open-view', onOpen);
  }, []);

  // Deck links (/deck/:slug, /deck/:slug/:n) open the deck at that slide.
  // The deck plugin checks who may see it; the link itself grants nothing.
  useEffect(() => {
    const m = deckLink.current;
    if (!m) return;
    window.history.replaceState(null, '', '/');
    setActiveViewId('deck');
    setViewState({ slug: m[1], n: m[2] ? Number(m[2]) : 1 });
    setDrawerClosed(true);
    // Runs once on mount: the link is the URL the app was opened with.
  }, []);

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

  useEffect(() => {
    if (!e2e.ready) return;
    let cancelled = false;
    void (async () => {
      const out: Record<string, string> = {};
      for (const dm of conversations) {
        const last = dm.lastMessage;
        const partner = dm.participants.filter((p) => p.id !== actor.id);
        if (!last?.properties?.encrypted || partner.length !== 1) continue;
        try {
          out[dm.id] = await e2e.decrypt(last.content, last.properties.iv as string, partner[0].id);
        } catch {
          /* leave it out: the sidebar shows the encrypted placeholder */
        }
      }
      if (!cancelled) setDmPreviews(out);
    })();
    return () => {
      cancelled = true;
    };
  }, [conversations, e2e.ready, e2e.decrypt, actor.id]);

  return (
    <EmbedHostProvider host={{ actor, onPreviewEmbed: openEmbedPreview }}>
      {!actor.emailVerified && <VerificationBanner />}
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
            // The right panel shows one thing at a time; members comes last
            // in that order, so clear whatever sits in front of it.
            setEmbedSidebar(null);
            setThreadMessageId(null);
            setThreadReplies([]);
            setShowGlossary(false);
            setShowPins(false);
            closeView();
            setShowMembers(true);
            // On a narrow screen the members list opens as a sheet.
            setMembersSheet(true);
          }}
          onShowGlossary={() => setShowGlossary(true)}
          onShowServerSettings={
            ['owner', 'admin'].includes(callerRole) ? () => openView('server-settings') : undefined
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
              const hostCheck: ViewHostContext = {
                actor,
                selectedServer: selectedServer
                  ? { id: selectedServer.id, name: selectedServer.name }
                  : null,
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
              return v.isAvailable(hostCheck);
            })
            .map((v) => ({ id: v.id, label: v.label, icon: v.icon, everywhere: v.everywhere }))}
          onOpenView={openView}
          onJoinVoice={joinVoice}
          activeVoiceChannelId={voice.state.channelId}
          pluginSlots={(() => {
            const sidebarHost: SidebarSlotHostContext = {
              actor,
              selectedServerId: selectedServer?.id ?? null,
              selectedServerName: selectedServer?.name ?? null,
              channels,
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
          {activeViewId && activeViewId !== 'house' && (
            <PhoneViewBar onOpenDrawer={() => setDrawerClosed(false)} />
          )}
          {(() => {
            if (!activeViewId) return null;
            const def = getView(activeViewId);
            if (!def) return null;
            const hostCtx: ViewHostContext = {
              actor,
              selectedServer: selectedServer
                ? { id: selectedServer.id, name: selectedServer.name }
                : null,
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
            return createElement(def.View, { host: hostCtx, viewState });
          })()}
          {!activeViewId && (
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
                onOpenRoom={roomPeer && !roomOpen ? toggleRoom : undefined}
                roomLabel={
                  roomPeer
                    ? t('channelHeader.roomOf', {
                        name: roomPeer.displayName ?? roomPeer.preferredUsername,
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
                      if (new Date(latestOwn.message.published) > new Date(lastReadAt)) return null;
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

        {/* === Unified right panel === */}
        {embedSidebar ? (
          <EmbedSidebar
            target={embedSidebar}
            actor={actor}
            serverId={selectedServer?.id ?? null}
            navCtx={navCtx}
            onClose={() => setEmbedSidebar(null)}
          />
        ) : threadMessageId ? (
          <SidePanel
            title={t('thread.title')}
            onClose={() => {
              setThreadMessageId(null);
              setThreadReplies([]);
            }}
            wide
          >
            <ThreadPanel
              parentMessage={messages.find((m) => m.message.id === threadMessageId)!}
              replies={threadReplies}
              loading={threadLoading}
              onSendReply={sendThreadReply}
              onClose={() => {
                setThreadMessageId(null);
                setThreadReplies([]);
              }}
            />
          </SidePanel>
        ) : showGlossary && activeChannelId ? (
          <SidePanel title={t('glossary.title')} onClose={() => setShowGlossary(false)}>
            <GlossaryEditor channelId={activeChannelId} onClose={() => setShowGlossary(false)} />
          </SidePanel>
        ) : showPins && activeChannelId ? (
          <SidePanel title={t('pins.title')} onClose={() => setShowPins(false)}>
            <div className="pinned-list">
              {pinnedData.length === 0 && (
                <div className="scroll-list-empty">{t('pins.empty')}</div>
              )}
              {pinnedData.map((item) => {
                const authorName = item.author.displayName ?? item.author.preferredUsername;
                const snippet =
                  item.message.content.length > 200
                    ? item.message.content.slice(0, 200) + '…'
                    : item.message.content;
                const chName = !dmMode ? selectedChannel?.name : undefined;
                const srvName = !dmMode ? selectedServer?.name : undefined;
                return (
                  <div key={item.message.id} className="pinned-item">
                    <div
                      className="message-embed ok pinned-embed"
                      role="button"
                      tabIndex={0}
                      onClick={() => jumpToMessage(item.message.id)}
                      style={{ cursor: 'pointer' }}
                    >
                      <span className="message-embed-icon">💬</span>
                      <span className="message-embed-body">
                        <span className="message-embed-meta">
                          <strong>{authorName}</strong>
                          {chName && <> · #{chName}</>}
                          {srvName && (
                            <>
                              {' '}
                              · <span className="message-embed-server">{srvName}</span>
                            </>
                          )}
                        </span>
                        <span className="message-embed-snippet">{snippet}</span>
                      </span>
                    </div>
                    <button
                      className="pinned-unpin-btn"
                      onClick={() => void handleUnpin(item.message.id)}
                      title={t('pins.unpin')}
                    >
                      ×
                    </button>
                  </div>
                );
              })}
            </div>
          </SidePanel>
        ) : roomPeer && !activeViewId ? (
          roomOpen ? (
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
                  name: roomPeer.preferredUsername,
                  label: roomPeer.displayName ?? roomPeer.preferredUsername,
                  avatarUrl: roomPeer.avatarUrl,
                }}
                member={roomMember}
                openView={openView}
                openEmbed={(kind, slug) => setEmbedSidebar({ kind, slug, expand: true })}
              />
            </div>
          ) : (
            <button
              type="button"
              className="daemon-room-rail"
              onClick={toggleRoom}
              title={`Open ${roomPeer.displayName ?? roomPeer.preferredUsername}'s room`}
            >
              🪶
            </button>
          )
        ) : selectedServer && !dmMode && !activeViewId && showMembers ? (
          <SidePanel
            title={t('members.title')}
            onClose={() => {
              setShowMembers(false);
              setMembersSheet(false);
            }}
            hiddenWhenNarrow={!membersSheet}
          >
            <MemberList
              serverId={selectedServer.id}
              members={members}
              actor={actor}
              callerRole={callerRole}
              presenceStatus={presenceStatus}
              onKick={kick}
              onClose={() => {
                setShowMembers(false);
                setMembersSheet(false);
              }}
              onRolesChanged={reloadMembers}
            />
          </SidePanel>
        ) : null}

        {/* Settings now renders as a registered view — see
         register-builtin.ts SettingsView. */}
        {showCreateServer && (
          <CreateServerModal
            initialMode={showCreateServer}
            onCreateServer={async (name, desc) => {
              await createServer({ name, description: desc });
              setDmMode(false);
            }}
            onJoinServer={async (id) => {
              await joinServer(id);
              setDmMode(false);
            }}
            onJoinedRemote={() => {
              void refreshServers();
              setDmMode(false);
            }}
            onClose={() => setShowCreateServer(false)}
          />
        )}
        {showCreateChannel && selectedServer && (
          <CreateChannelModal
            onCreateChannel={async (name, category, isPrivate, channelType) => {
              await createChannel({ name, category, isPrivate, channelType });
            }}
            onClose={() => setShowCreateChannel(false)}
          />
        )}
        {showNewDM && (
          <NewDMModal
            onStartDM={async (participantId) => {
              // Open the new DM in the main pane, like picking it in the sidebar.
              await startDM(participantId);
              setDmMode(true);
              closeView();
              setDrawerClosed(true);
            }}
            onClose={() => setShowNewDM(false)}
          />
        )}
        {/* MemberList, GlossaryEditor, and ThreadPanel now render in the
         unified right panel above (SidePanel wrappers). */}
        {/* Server settings now renders as a registered view. */}
        {/* Profile now renders as the Profile tab within the settings view. */}
        {/* Mentions now renders as a registered view. */}
        {showSearch && <SearchPanel onClose={() => setShowSearch(false)} />}
        {showChannelInvite && activeChannelId && (
          <ChannelInviteModal
            channelId={activeChannelId}
            serverId={selectedServer?.id}
            onClose={() => setShowChannelInvite(false)}
          />
        )}
        {/* Friends now renders as a registered view. */}
        {/* Audit log now renders as a tab in the server-settings view. */}
        {/* Channel settings now renders as a registered view. */}
        {voice.state.channelId &&
          // Hide the floating widget when the user is already viewing the
          // full-size CallView for this same channel.
          !(
            activeViewId === null &&
            selectedChannel?.id === voice.state.channelId &&
            selectedChannel?.channelType === 'voice'
          ) &&
          (() => {
            const vCh = channels.find((c) => c.id === voice.state.channelId);
            return (
              <VoicePanel
                channelName={vCh?.name ?? 'voice'}
                actor={actor}
                voice={voice.state}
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
            );
          })()}
      </div>
      <IntroOverlay openView={openView} startDM={openDMWith} />
    </EmbedHostProvider>
  );
}
