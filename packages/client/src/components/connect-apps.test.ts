// SPDX-License-Identifier: MIT
import { describe, it, expect } from 'vitest';
import type { AgentTokenView, AgentView } from '@babelr/shared';
import { agentsWithTokens, connectionFor } from './connect-apps';

const agent = (id: string, extra: Partial<AgentView> = {}) =>
  ({ id, preferredUsername: id, activeTokens: 1, suspendedAt: null, ...extra }) as AgentView;

const token = (id: string, name: string, extra: Partial<AgentTokenView> = {}): AgentTokenView => ({
  id,
  name,
  scopes: [],
  createdAt: '2026-12-15T10:00:00.000Z',
  lastUsedAt: null,
  expiresAt: null,
  revokedAt: null,
  ...extra,
});

describe('connectionFor', () => {
  it('finds the token ./house connect minted', () => {
    const c = connectionFor('claude-desktop', [agent('claude')], {
      claude: [token('t1', 'Claude (./house connect claude-desktop)')],
    });
    expect(c?.agent.id).toBe('claude');
    expect(c?.token.id).toBe('t1');
  });

  it('ignores other tokens, revoked ones and other apps', () => {
    const tokens = {
      claude: [
        token('a', 'vessel'),
        token('b', 'Claude (./house connect claude-desktop)', {
          revokedAt: '2026-12-15T11:00:00Z',
        }),
        token('c', 'X (./house connect chatgpt)'),
      ],
    };
    expect(connectionFor('claude-desktop', [agent('claude')], tokens)).toBeNull();
  });

  it('ignores an expired token and a suspended agent', () => {
    const name = 'Claude (./house connect claude-desktop)';
    const now = new Date('2026-12-15T12:00:00Z');
    expect(
      connectionFor(
        'claude-desktop',
        [agent('claude')],
        { claude: [token('e', name, { expiresAt: '2026-12-15T11:00:00Z' })] },
        now,
      ),
    ).toBeNull();
    expect(
      connectionFor(
        'claude-desktop',
        [agent('claude', { suspendedAt: '2026-12-15T11:00:00Z' })],
        { claude: [token('t', name)] },
        now,
      ),
    ).toBeNull();
  });

  it('takes the newest when a reconnect left two', () => {
    const name = 'Claude (./house connect claude-desktop)';
    const c = connectionFor('claude-desktop', [agent('claude')], {
      claude: [
        token('old', name, { createdAt: '2026-12-14T00:00:00Z' }),
        token('new', name, { createdAt: '2026-12-15T00:00:00Z' }),
      ],
    });
    expect(c?.token.id).toBe('new');
  });
});

describe('agentsWithTokens', () => {
  it('skips suspended agents and ones with no live token', () => {
    const got = agentsWithTokens([
      agent('a'),
      agent('b', { activeTokens: 0 }),
      agent('c', { suspendedAt: 'x' }),
    ]);
    expect(got.map((a) => a.id)).toEqual(['a']);
  });
});
