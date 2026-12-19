// SPDX-License-Identifier: MIT
import { useEffect, useRef, useState } from 'react';
import type {
  AgentReplyStatusView,
  MessageWithAuthor,
  ActorProfile,
  WikiRefKind,
} from '@babelr/shared';
import { useT } from '../i18n/I18nProvider';
import type { CachedTranslation } from '../translation';
import { MessageItem } from './MessageItem';
import { AgentStatusLine } from './AgentStatusLine';
import { foldActivity, folds } from './activityFold';

interface MessageListProps {
  messages: MessageWithAuthor[];
  loading: boolean;
  hasMore: boolean;
  onLoadMore: () => void;
  translations: Map<string, CachedTranslation>;
  isTranslating: (messageId: string) => boolean;
  actor?: ActorProfile;
  messageReactions?: Map<string, Record<string, string[]>>;
  onToggleReaction?: (messageId: string, emoji: string) => void;
  agentStatuses?: Map<string, AgentReplyStatusView[]>;
  onRetryAgentReply?: (messageId: string, agentId: string) => Promise<void>;
  onOpenThread?: (messageId: string) => void;
  onEditMessage?: (messageId: string, content: string) => void;
  onDeleteMessage?: (messageId: string) => void;
  onConvertToWikiPage?: (message: MessageWithAuthor) => void;
  onPreviewEmbed?: (kind: WikiRefKind, slug: string, serverSlug?: string) => void;
  callerRole?: string;
  pinnedMessageIds?: Set<string>;
  onPinMessage?: (messageId: string) => void;
  onUnpinMessage?: (messageId: string) => void;
  highlightMessageId?: string | null;
}

export function MessageList({
  messages,
  loading,
  hasMore,
  onLoadMore,
  translations,
  isTranslating,
  actor,
  messageReactions,
  onToggleReaction,
  agentStatuses,
  onRetryAgentReply,
  onOpenThread,
  onEditMessage,
  onDeleteMessage,
  onConvertToWikiPage,
  onPreviewEmbed,
  callerRole,
  pinnedMessageIds,
  onPinMessage,
  onUnpinMessage,
  highlightMessageId,
}: MessageListProps) {
  const bottomRef = useRef<HTMLDivElement>(null);
  const containerRef = useRef<HTMLDivElement>(null);
  const shouldAutoScroll = useRef(true);

  // Track if user is near bottom
  const [showJumpToPresent, setShowJumpToPresent] = useState(false);

  const handleScroll = () => {
    const el = containerRef.current;
    if (!el) return;
    const atBottom = el.scrollHeight - el.scrollTop - el.clientHeight < 100;
    shouldAutoScroll.current = atBottom;
    setShowJumpToPresent(!atBottom);
  };

  const scrollToBottom = () => {
    bottomRef.current?.scrollIntoView({ behavior: 'smooth' });
  };

  // Auto-scroll on new messages
  useEffect(() => {
    if (shouldAutoScroll.current) {
      bottomRef.current?.scrollIntoView({ behavior: 'smooth' });
    }
  }, [messages.length]);

  const t = useT();

  const [openFolds, setOpenFolds] = useState<Set<string>>(() => new Set());

  const renderItem = (item: MessageWithAuthor, i: number) => {
    const prevItem = i > 0 ? messages[i - 1] : null;
    // A row continues the one above only on the same side of a fold: speech after a
    // folded run, or the first of a run, gets its own header.
    const compact = prevItem?.author.id === item.author.id && folds(prevItem) === folds(item);
    return (
      <MessageItem
        key={item.message.id}
        data={item}
        compact={compact}
        translation={translations.get(item.message.id)}
        isTranslating={isTranslating(item.message.id)}
        actor={actor}
        messageReactions={messageReactions?.get(item.message.id)}
        onToggleReaction={
          onToggleReaction ? (emoji) => onToggleReaction(item.message.id, emoji) : undefined
        }
        onReply={onOpenThread ? () => onOpenThread(item.message.id) : undefined}
        replyCount={item.message.replyCount}
        onEdit={onEditMessage ? (content) => onEditMessage(item.message.id, content) : undefined}
        onDelete={onDeleteMessage ? () => onDeleteMessage(item.message.id) : undefined}
        canDelete={
          actor?.id === item.message.authorId ||
          ['owner', 'admin', 'moderator'].includes(callerRole ?? '')
        }
        onConvertToWikiPage={onConvertToWikiPage ? () => onConvertToWikiPage(item) : undefined}
        onPreviewEmbed={onPreviewEmbed}
        isPinned={pinnedMessageIds?.has(item.message.id)}
        onPin={onPinMessage ? () => onPinMessage(item.message.id) : undefined}
        onUnpin={onUnpinMessage ? () => onUnpinMessage(item.message.id) : undefined}
        highlighted={highlightMessageId === item.message.id}
      />
    );
  };

  if (loading) {
    return <div className="message-list loading">{t('messages.loadingMessages')}</div>;
  }

  return (
    <div className="message-list" ref={containerRef} onScroll={handleScroll} data-tour="messages">
      {hasMore && (
        <button className="load-more" onClick={onLoadMore}>
          {t('messages.loadMore')}
        </button>
      )}
      {messages.length === 0 && <div className="no-messages">{t('messages.empty')}</div>}
      {foldActivity(messages).map((seg) => {
        if (seg.kind === 'message') return renderItem(seg.item, seg.index);
        const open = openFolds.has(seg.key);
        const who = seg.items[0].author.displayName ?? seg.items[0].author.preferredUsername;
        return (
          <div key={seg.key} className={`activity-fold${open ? ' activity-fold-open' : ''}`}>
            <button
              type="button"
              className="activity-fold-line"
              aria-expanded={open}
              onClick={() =>
                setOpenFolds((prev) => {
                  const next = new Set(prev);
                  if (next.has(seg.key)) next.delete(seg.key);
                  else next.add(seg.key);
                  return next;
                })
              }
            >
              <span className="activity-fold-chevron" aria-hidden="true">
                {open ? '▾' : '▸'}
              </span>
              {t(seg.items.length === 1 ? 'activity.didOne' : 'activity.didMany', {
                name: who,
                count: String(seg.items.length),
              })}
            </button>
            {open && seg.items.map((item, k) => renderItem(item, seg.firstIndex + k))}
          </div>
        );
      })}
      {messages.map((item, i) => {
        // Replies under way go where the reply will land: after everything.
        const statuses = agentStatuses?.get(item.message.id);
        if (!statuses?.some((s) => s.state !== 'done')) return null;
        const isLast = i === messages.length - 1;
        const text = item.message.properties?.encrypted ? '' : item.message.content;
        return (
          <AgentStatusLine
            key={`reply-${item.message.id}`}
            statuses={statuses}
            replyingTo={
              isLast || !text ? undefined : text.length > 60 ? `${text.slice(0, 60)}…` : text
            }
            onRetry={
              // The author may ask for a retry, and so may the sponsor of an
              // agent's message (the server agrees).
              onRetryAgentReply &&
              (actor?.id === item.message.authorId ||
                (item.message.properties?.sponsor as { id?: string } | undefined)?.id === actor?.id)
                ? (agentId) => onRetryAgentReply(item.message.id, agentId)
                : undefined
            }
          />
        );
      })}
      <div ref={bottomRef} />
      {showJumpToPresent && (
        <button type="button" className="jump-to-present" onClick={scrollToBottom}>
          {t('messages.jumpToPresent')}
        </button>
      )}
    </div>
  );
}
