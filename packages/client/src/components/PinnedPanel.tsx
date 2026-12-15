// SPDX-License-Identifier: MIT
import type { MessageWithAuthor } from '@babelr/shared';
import { useT } from '../i18n/I18nProvider';
import { AuthorKindBadge } from './KindBadge';

/** The pinned messages of the open conversation, each a card that jumps to it. */
export function PinnedPanel({
  pinned,
  channelName,
  serverName,
  onJump,
  onUnpin,
}: {
  pinned: MessageWithAuthor[];
  channelName?: string;
  serverName?: string;
  onJump: (messageId: string) => void;
  onUnpin: (messageId: string) => void;
}) {
  const t = useT();
  return (
    <div className="pinned-list">
      {pinned.length === 0 && <div className="scroll-list-empty">{t('pins.empty')}</div>}
      {pinned.map((item) => {
        const authorName = item.author.displayName ?? item.author.preferredUsername;
        const snippet =
          item.message.content.length > 200
            ? item.message.content.slice(0, 200) + '…'
            : item.message.content;
        return (
          <div key={item.message.id} className="pinned-item">
            <div
              className="message-embed ok pinned-embed"
              role="button"
              tabIndex={0}
              onClick={() => onJump(item.message.id)}
              style={{ cursor: 'pointer' }}
            >
              <span className="message-embed-icon">💬</span>
              <span className="message-embed-body">
                <span className="message-embed-meta">
                  <strong>{authorName}</strong>
                  <AuthorKindBadge author={item.author} message={item.message} />
                  {channelName && <> · #{channelName}</>}
                  {serverName && (
                    <>
                      {' '}
                      · <span className="message-embed-server">{serverName}</span>
                    </>
                  )}
                </span>
                <span className="message-embed-snippet">{snippet}</span>
              </span>
            </div>
            <button
              className="pinned-unpin-btn"
              onClick={() => onUnpin(item.message.id)}
              title={t('pins.unpin')}
            >
              ×
            </button>
          </div>
        );
      })}
    </div>
  );
}
