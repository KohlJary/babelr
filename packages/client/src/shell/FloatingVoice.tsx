// SPDX-License-Identifier: MIT
import type { ActorProfile, ChannelView } from '@babelr/shared';
import { VoicePanel } from '../components/VoicePanel';
import type { useVoice } from '../hooks/useVoice';

/** The small call widget that floats while you're in a voice channel and
 *  looking at something else. */
export function FloatingVoice({
  voice,
  actor,
  channels,
}: {
  voice: ReturnType<typeof useVoice>;
  actor: ActorProfile;
  channels: ChannelView[];
}) {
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
}
