// SPDX-License-Identifier: MIT
import { describe, it, expect } from 'vitest';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import type { AgentReplyStatusView } from '@babelr/shared';
import { AgentStatusLine } from './AgentStatusLine';

const cass = {
  id: 'a1',
  preferredUsername: 'cass',
  displayName: 'Cass',
  kind: 'agent',
  memberKind: 'daemon',
};
const status = (state: string, detail = ''): AgentReplyStatusView =>
  ({
    agent: cass,
    state,
    detail,
    updatedAt: new Date().toISOString(),
  }) as unknown as AgentReplyStatusView;
const html = (props: Parameters<typeof AgentStatusLine>[0]) =>
  renderToStaticMarkup(createElement(AgentStatusLine, props));

describe("an agent's reply under way is a row in its own name", () => {
  it('shows the agent, its badge and how it is going', () => {
    const out = html({ statuses: [status('working')] });
    expect(out).toContain('reply-placeholder');
    expect(out).toContain('Cass');
    expect(out).toContain('author-kind-daemon');
    expect(out).not.toContain('re: ');
  });

  it('says which message it answers when that message is not the last', () => {
    expect(html({ statuses: [status('working')], replyingTo: 'what time is it' })).toContain(
      're: “what time is it”',
    );
  });

  it('a failed reply offers Retry only to someone who may ask for one', async () => {
    const retry = async () => {};
    expect(html({ statuses: [status('failed', 'timeout')], onRetry: retry })).toContain(
      'agent-status-retry',
    );
    expect(html({ statuses: [status('failed', 'timeout')] })).not.toContain('agent-status-retry');
  });

  it('a finished reply leaves nothing behind', () => {
    expect(html({ statuses: [status('done')] })).toBe('');
  });
});
