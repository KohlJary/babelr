// SPDX-License-Identifier: MIT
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
}: {
  kind?: string | null;
  memberKind?: string | null;
  title?: string;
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
    <span className={`author-kind-badge author-kind-${memberKind ?? kind}`} title={title}>
      {word}
    </span>
  );
}
