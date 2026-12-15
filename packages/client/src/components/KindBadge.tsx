// SPDX-License-Identifier: MIT
import type { MessageWithAuthor } from '@babelr/shared';
import { useT } from '../i18n/I18nProvider';

/**
 * The one word for what a non-person member is: daemon or helper (the
 * server's memberKind), falling back to agent or service where an older
 * payload has no memberKind. People get no badge.
 */
export function KindBadge({
  kind,
  memberKind,
  title,
  compact = false,
}: {
  kind?: string | null;
  memberKind?: string | null;
  title?: string;
  /** A continuation row: the short form, beside the time gutter. */
  compact?: boolean;
}) {
  const t = useT();
  if (kind !== 'agent' && kind !== 'service') return null;
  const word =
    memberKind === 'daemon'
      ? t('agents.badgeDaemon')
      : memberKind === 'helper'
        ? t('agents.badgeHelper')
        : kind === 'service'
          ? t('agents.badgeService')
          : t('agents.badgeAgent');
  return (
    <span
      className={`author-kind-badge author-kind-${memberKind ?? kind}${compact ? ' author-kind-badge-compact' : ''}`}
      title={title ?? word}
    >
      {word}
    </span>
  );
}

/**
 * The badge for a message's author: reads the provenance the server stamped
 * on the message (or the author's kind from the server), never anything a
 * client could claim. On every row that shows a message: full, compact,
 * mentions and pins.
 */
export function AuthorKindBadge({
  author,
  message,
  compact = false,
}: {
  author: MessageWithAuthor['author'];
  message: MessageWithAuthor['message'];
  compact?: boolean;
}) {
  const t = useT();
  const props = message.properties as
    | { authorKind?: string; sponsor?: { preferredUsername?: string } }
    | undefined;
  const kind = props?.authorKind ?? author.kind;
  const sponsor = props?.sponsor?.preferredUsername;
  return (
    <KindBadge
      kind={kind}
      memberKind={author.memberKind}
      compact={compact}
      title={sponsor ? t('agents.sponsoredBy', { name: sponsor }) : undefined}
    />
  );
}
