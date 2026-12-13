// SPDX-License-Identifier: MIT
import { useEffect, useRef, useState } from 'react';
import type { ChannelView } from '@babelr/shared';
import type { useVoice, UseVoiceState } from './useVoice';

/**
 * Joining a voice channel: a join that fails (no mic, no permission, a
 * server error) is remembered against its channel so the channel can say
 * why and offer a retry (FINDINGS #68).
 */
export function useVoiceJoin(voice: ReturnType<typeof useVoice>, channels: ChannelView[]) {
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
  return { voiceJoinError, setVoiceJoinError, joinVoice };
}
