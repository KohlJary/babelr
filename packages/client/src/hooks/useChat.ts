// SPDX-License-Identifier: MIT
import { useState, useEffect, useCallback, useRef, useMemo } from 'react';
import type { ActorProfile, AuthorView, MessageWithAuthor, WsServerMessage } from '@babelr/shared';
import * as api from '../api';
import { showDesktopNotification } from '../push';
import { useWebSocket } from './useWebSocket';
import { UNDECRYPTABLE } from './useE2E';
import type { E2EContext } from './useE2E';

interface E2EOptions {
  e2e: E2EContext;
  recipientId: string;
}

export interface ChatNotificationContext {
  channelName?: string;
  serverName?: string;
}

export function useChat(
  actor: ActorProfile,
  channelId: string | null,
  isDM = false,
  e2eOptions?: E2EOptions,
  /** Extra WS handler called for every message — used to pipe
   *  channel-scoped events to hooks (like useReactions) that don't
   *  have their own WS subscription. */
  extraWsHandler?: (msg: WsServerMessage) => void,
  notifCtx?: ChatNotificationContext,
) {
  const [messages, setMessages] = useState<MessageWithAuthor[]>([]);
  const [loading, setLoading] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [hasMore, setHasMore] = useState(false);
  const [cursor, setCursor] = useState<string | undefined>();
  type TypingEntry = { actor: AuthorView; timeout: ReturnType<typeof setTimeout> };
  const [typingMap, setTypingMap] = useState<Map<string, TypingEntry>>(() => new Map());
  const e2eRef = useRef(e2eOptions);
  e2eRef.current = e2eOptions;
  const typingDebounceRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

  const typingUsers = useMemo(
    () => Array.from(typingMap.values()).map((v) => v.actor),
    [typingMap],
  );

  const handleWsMessage = useCallback(
    (msg: WsServerMessage) => {
      // The tab shares one socket, subscribed to every channel any
      // component follows, so drop channel events meant for another one.
      const msgChannel =
        msg.type === 'message:new'
          ? msg.payload.message?.channelId
          : msg.type === 'message:updated' ||
              msg.type === 'message:deleted' ||
              msg.type === 'typing:start'
            ? msg.payload.channelId
            : undefined;
      if (msgChannel && msgChannel !== channelId) return;
      if (msg.type === 'message:updated') {
        const applyUpdate = (content: string) =>
          setMessages((prev) =>
            prev.map((m) => {
              if (m.message.id !== msg.payload.messageId) return m;
              const updated = {
                ...m,
                message: {
                  ...m.message,
                  content,
                  updated: msg.payload.updatedAt,
                },
              };
              // A re-encrypted DM edit brings its new IV.
              if (msg.payload.encrypted && msg.payload.iv) {
                updated.message = {
                  ...updated.message,
                  properties: {
                    ...((updated.message.properties as Record<string, unknown>) ?? {}),
                    encrypted: true,
                    iv: msg.payload.iv,
                  },
                };
              }
              // Merge any extra fields (e.g. linkPreviews from unfurl)
              const extra = msg.payload as Record<string, unknown>;
              if (extra.linkPreviews) {
                updated.message = {
                  ...updated.message,
                  properties: {
                    ...((updated.message.properties as Record<string, unknown>) ?? {}),
                    linkPreviews: extra.linkPreviews,
                  },
                };
              }
              return updated;
            }),
          );
        const e2e = e2eRef.current;
        if (isDM && msg.payload.encrypted && msg.payload.iv && e2e?.e2e.ready) {
          e2e.e2e
            .decrypt(msg.payload.content, msg.payload.iv, e2e.recipientId)
            .then(applyUpdate, () => applyUpdate(UNDECRYPTABLE));
        } else {
          applyUpdate(msg.payload.content);
        }
      } else if (msg.type === 'message:deleted') {
        setMessages((prev) => prev.filter((m) => m.message.id !== msg.payload.messageId));
      } else if (msg.type === 'message:new') {
        const e2e = e2eRef.current;
        if (isDM && e2e?.e2e.ready && msg.payload.message.properties?.encrypted) {
          e2e.e2e.decryptMsg(msg.payload, e2e.recipientId).then((decrypted) => {
            setMessages((prev) => [...prev, decrypted]);
          });
        } else {
          setMessages((prev) => [...prev, msg.payload]);
        }
        // Desktop notification for messages from other users
        if (msg.payload.author?.id !== actor.id) {
          const sender =
            msg.payload.author?.displayName ?? msg.payload.author?.preferredUsername ?? '';
          const ctx = notifCtx;
          const title =
            ctx?.serverName && ctx?.channelName
              ? `${sender} · #${ctx.channelName} · ${ctx.serverName}`
              : ctx?.channelName
                ? `${sender} · #${ctx.channelName}`
                : sender;
          const content = msg.payload.message?.content ?? '';
          showDesktopNotification(title, content.slice(0, 200), `msg-${channelId}`);
        }
        // Clear typing indicator when user sends a message
        if (msg.payload.author) {
          setTypingMap((prev) => {
            const next = new Map(prev);
            const entry = next.get(msg.payload.author.id);
            if (entry) clearTimeout(entry.timeout);
            next.delete(msg.payload.author.id);
            return next;
          });
        }
      } else if (msg.type === 'typing:start') {
        const { actor: typingActor } = msg.payload;
        setTypingMap((prev) => {
          const next = new Map(prev);
          const existing = next.get(typingActor.id);
          if (existing) clearTimeout(existing.timeout);
          const timeout = setTimeout(() => {
            setTypingMap((p) => {
              const n = new Map(p);
              n.delete(typingActor.id);
              return n;
            });
          }, 3000);
          next.set(typingActor.id, { actor: typingActor, timeout });
          return next;
        });
      }
      // Forward to extra handler (reactions, etc.)
      extraWsHandler?.(msg);
    },
    [isDM, extraWsHandler, channelId],
  );

  const { connected, send } = useWebSocket(!!actor, handleWsMessage);

  // A DM's history can only be decrypted once E2E is ready and the recipient is known. Opened from
  // its URL (a reload, a bookmark) the history arrived before either, stayed ciphertext, and was never
  // tried again. Reloading when this key changes decrypts it as soon as it can be.
  const e2eKey = isDM && e2eOptions?.e2e.ready ? e2eOptions.recipientId : '';

  // Load history when channel changes, and for a DM again when E2E becomes available
  useEffect(() => {
    if (!channelId) {
      setMessages([]);
      return;
    }

    let stale = false;
    setLoading(true);
    setLoadError(null);
    setMessages([]);
    setCursor(undefined);

    api
      .getMessages(channelId, undefined, isDM)
      .then(async (res) => {
        let msgs = res.messages.reverse();

        // Decrypt DM history if E2E is available
        const e2e = e2eRef.current;
        if (isDM && e2e?.e2e.ready) {
          msgs = await e2e.e2e.decryptMsgs(msgs, e2e.recipientId);
        }
        if (stale) return;

        setMessages(msgs);
        setHasMore(res.hasMore);
        if (res.cursor) setCursor(res.cursor);
        setLoading(false);
      })
      // A failed load says so, instead of loading forever (or reading as an empty channel).
      .catch((err: Error) => {
        if (stale) return;
        setLoading(false);
        setLoadError(err?.message || 'Couldn’t load messages.');
      });

    // Mark channel as read when viewing
    if (!isDM) {
      api.markChannelAsRead(channelId).catch((err) => {
        console.error('Failed to mark as read:', err);
      });
    }
    return () => {
      stale = true;
    };
  }, [channelId, isDM, e2eKey]);

  // Subscribe via WS when channel and connection are ready
  useEffect(() => {
    if (!channelId || !connected) return;

    send({ type: 'channel:subscribe', payload: { channelId } });

    return () => {
      send({ type: 'channel:unsubscribe', payload: { channelId } });
    };
  }, [channelId, connected, send]);

  const loadMore = useCallback(async () => {
    if (!channelId || !cursor || !hasMore) return;

    const res = await api.getMessages(channelId, cursor, isDM);
    let msgs = res.messages.reverse();

    const e2e = e2eRef.current;
    if (isDM && e2e?.e2e.ready) {
      msgs = await e2e.e2e.decryptMsgs(msgs, e2e.recipientId);
    }

    setMessages((prev) => [...msgs, ...prev]);
    setHasMore(res.hasMore);
    if (res.cursor) setCursor(res.cursor);
  }, [channelId, cursor, hasMore, isDM]);

  /** DMs are end-to-end encrypted and the server refuses plaintext, so
   *  there is no fallback: if encryption isn't ready, or the recipient
   *  has no public key, this throws and nothing is sent. Each call
   *  encrypts under a fresh IV. Outside DMs, content passes through. */
  const encryptForDM = useCallback(
    async (
      content: string,
    ): Promise<{ content: string; properties?: { encrypted: true; iv: string } }> => {
      if (!isDM) return { content };
      const e2e = e2eRef.current;
      if (!e2e?.e2e.ready || !e2e.recipientId) {
        throw new Error('Encryption is not ready, so this DM was not sent.');
      }
      const encrypted = await e2e.e2e.encrypt(content, e2e.recipientId);
      return { content: encrypted.ciphertext, properties: { encrypted: true, iv: encrypted.iv } };
    },
    [isDM],
  );

  /** Decrypt DM messages fetched outside this hook (e.g. thread replies). */
  const decryptForDM = useCallback(
    async (msgs: MessageWithAuthor[]): Promise<MessageWithAuthor[]> => {
      const e2e = e2eRef.current;
      if (!isDM || !e2e?.e2e.ready) return msgs;
      return e2e.e2e.decryptMsgs(msgs, e2e.recipientId);
    },
    [isDM],
  );

  const sendMessage = useCallback(
    async (
      content: string,
      attachments?: { url: string; filename: string; contentType: string }[],
    ) => {
      if (!channelId) return;

      const properties: Record<string, unknown> = {};
      if (attachments && attachments.length > 0) {
        properties.attachments = attachments;
      }

      const out = await encryptForDM(content);
      Object.assign(properties, out.properties);
      const hasProps = Object.keys(properties).length > 0;
      await api.sendMessage(channelId, out.content, isDM, hasProps ? properties : undefined);
    },
    [channelId, isDM, encryptForDM],
  );

  const notifyTyping = useCallback(() => {
    if (!channelId || !connected) return;
    if (typingDebounceRef.current) return; // Already sent recently
    send({ type: 'typing:start', payload: { channelId } });
    typingDebounceRef.current = setTimeout(() => {
      typingDebounceRef.current = undefined;
    }, 2000);
  }, [channelId, connected, send]);

  const updateMessageContent = useCallback((messageId: string, content: string) => {
    setMessages((prev) =>
      prev.map((m) =>
        m.message.id === messageId
          ? { ...m, message: { ...m.message, content, updated: new Date().toISOString() } }
          : m,
      ),
    );
  }, []);

  const removeMessage = useCallback((messageId: string) => {
    setMessages((prev) => prev.filter((m) => m.message.id !== messageId));
  }, []);

  return {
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
  };
}
