// SPDX-License-Identifier: MIT
import { CreateServerModal } from '../components/CreateServerModal';
import { CreateChannelModal } from '../components/CreateChannelModal';
import { NewDMModal } from '../components/NewDMModal';
import { SearchPanel } from '../components/SearchPanel';
import { ChannelInviteModal } from '../components/ChannelInviteModal';
import type { ShellState } from './shellState';
import type { useShellState } from './shellState';

type Actions = ReturnType<typeof useShellState>[1];

/** The shell's modals: which one is up is shell state; what they do is
 *  passed in (server and channel hooks live in ChatView). */
export function ShellModals({
  shell,
  actions,
  hasServer,
  serverId,
  activeChannelId,
  createServer,
  joinServer,
  refreshServers,
  createChannel,
  startDM,
}: {
  shell: ShellState;
  actions: Actions;
  hasServer: boolean;
  serverId: string | undefined;
  activeChannelId: string | null;
  createServer: (input: { name: string; description?: string }) => Promise<unknown>;
  joinServer: (id: string) => Promise<unknown>;
  refreshServers: () => Promise<unknown> | void;
  createChannel: (input: {
    name: string;
    category?: string;
    isPrivate?: boolean;
    channelType?: 'text' | 'voice';
  }) => Promise<unknown>;
  startDM: (participantId: string) => Promise<unknown>;
}) {
  const { setDmMode, setShowCreateServer, setShowCreateChannel, setShowNewDM, closeView } = actions;
  return (
    <>
      {shell.showCreateServer && (
        <CreateServerModal
          initialMode={shell.showCreateServer}
          onCreateServer={async (name, desc) => {
            await createServer({ name, description: desc });
            setDmMode(false);
          }}
          onJoinServer={async (id) => {
            await joinServer(id);
            setDmMode(false);
          }}
          onJoinedRemote={() => {
            void refreshServers();
            setDmMode(false);
          }}
          onClose={() => setShowCreateServer(false)}
        />
      )}
      {shell.showCreateChannel && hasServer && (
        <CreateChannelModal
          onCreateChannel={async (name, category, isPrivate, channelType) => {
            await createChannel({ name, category, isPrivate, channelType });
          }}
          onClose={() => setShowCreateChannel(false)}
        />
      )}
      {shell.showNewDM && (
        <NewDMModal
          onStartDM={async (participantId) => {
            // Open the new DM in the main pane, like picking it in the sidebar.
            await startDM(participantId);
            setDmMode(true);
            closeView();
            actions.setDrawerClosed(true);
          }}
          onClose={() => setShowNewDM(false)}
        />
      )}
      {shell.showSearch && <SearchPanel onClose={() => actions.setShowSearch(false)} />}
      {shell.showChannelInvite && activeChannelId && (
        <ChannelInviteModal
          channelId={activeChannelId}
          serverId={serverId}
          onClose={() => actions.setShowChannelInvite(false)}
        />
      )}
    </>
  );
}
