// SPDX-License-Identifier: MIT
import { useCallback, useEffect, useState } from 'react';
import type { MessageWithAuthor } from '@babelr/shared';
import * as api from '../api';

/** The open conversation's pinned messages, kept in sync over the socket. */
export function usePins(activeChannelId: string | null) {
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

  return { pinnedIds, pinnedData, handlePin, handleUnpin };
}
