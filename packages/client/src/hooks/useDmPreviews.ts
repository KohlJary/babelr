// SPDX-License-Identifier: MIT
import { useEffect, useState } from 'react';
import type { DMConversation } from '@babelr/shared';
import type { useE2E } from './useE2E';

/** The last message of each one-to-one DM, decrypted for the sidebar's
 *  preview line (the sidebar never shows ciphertext). */
export function useDmPreviews(
  conversations: DMConversation[],
  e2e: ReturnType<typeof useE2E>,
  actorId: string,
): Record<string, string> {
  const [dmPreviews, setDmPreviews] = useState<Record<string, string>>({});
  useEffect(() => {
    if (!e2e.ready) return;
    let cancelled = false;
    void (async () => {
      const out: Record<string, string> = {};
      for (const dm of conversations) {
        const last = dm.lastMessage;
        const partner = dm.participants.filter((p) => p.id !== actorId);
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
  }, [conversations, e2e.ready, e2e.decrypt, actorId]);
  return dmPreviews;
}
