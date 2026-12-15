// SPDX-License-Identifier: MIT
import { useEffect, useState } from 'react';
import type { ActorProfile } from '@babelr/shared';
import * as api from '../api';
import { useT } from '../i18n/I18nProvider';
import { useChat } from '../hooks/useChat';
import { useTranslation } from '../hooks/useTranslation';
import { useTranslationSettings } from '../hooks/useTranslationSettings';
import { MessageList } from './MessageList';
import { MessageInput } from './MessageInput';
import { TypingIndicator } from './TypingIndicator';

/**
 * The thread on a thing (Plans 649fc75f): a plan, a poll, a Review draft, a
 * session. One per thing per server, made the first time anyone opens it
 * (POST /servers/:id/things/:kind/:slug/thread), and an ordinary channel after
 * that: replies, reactions, translation, typing.
 */
export function ThingThread({
  serverId,
  kind,
  slug,
  actor,
}: {
  serverId: string;
  kind: string;
  slug: string;
  actor: ActorProfile;
}) {
  const t = useT();
  const [chatId, setChatId] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    let live = true;
    setChatId(null);
    setFailed(false);
    api
      .openThingThread(serverId, kind, slug)
      .then((r) => live && setChatId(r.chatId))
      .catch(() => live && setFailed(true));
    return () => {
      live = false;
    };
  }, [serverId, kind, slug]);
  const chat = useChat(actor, chatId, false);
  const { settings } = useTranslationSettings();
  const { translations, isTranslating } = useTranslation(chat.messages, settings);
  if (failed)
    return <div className="thing-thread thing-thread-empty">{t('things.threadUnavailable')}</div>;
  return (
    <section className="thing-thread">
      <h4 className="thing-thread-title">{t('things.thread')}</h4>
      {chatId && !chat.loading && chat.messages.length === 0 && (
        <div className="thing-thread-empty">{t('things.threadEmpty')}</div>
      )}
      <MessageList
        messages={chat.messages}
        loading={chat.loading}
        hasMore={chat.hasMore}
        onLoadMore={chat.loadMore}
        translations={translations}
        isTranslating={isTranslating}
        actor={actor}
      />
      <TypingIndicator users={chat.typingUsers} />
      <MessageInput
        onSend={chat.sendMessage}
        disabled={!chat.connected}
        onTyping={chat.notifyTyping}
      />
    </section>
  );
}
