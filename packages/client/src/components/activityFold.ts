// SPDX-License-Identifier: MIT
import type { MessageWithAuthor } from '@babelr/shared';

/**
 * Speech vs activity: an agent's messages marked as activity (a sync, a
 * status, a tool's output; `properties.activity`, which the sender sets)
 * fold into one line. Consecutive ones from the same agent fold together,
 * and with a run id only those of the same run do. A person's messages never
 * fold, whatever they claim.
 */
export type Segment =
  | { kind: 'message'; item: MessageWithAuthor; index: number }
  | { kind: 'fold'; key: string; items: MessageWithAuthor[]; firstIndex: number };

function activityRun(item: MessageWithAuthor): string | null {
  const props = item.message.properties as
    | { activity?: { run?: string }; authorKind?: string }
    | undefined;
  if (!props?.activity) return null;
  const kind = props.authorKind ?? item.author.kind;
  if (kind !== 'agent' && kind !== 'service') return null;
  return props.activity.run ?? '';
}

/** Whether this message folds (so the row after it isn't a continuation of it). */
export function folds(item: MessageWithAuthor): boolean {
  return activityRun(item) !== null;
}

export function foldActivity(messages: MessageWithAuthor[]): Segment[] {
  const out: Segment[] = [];
  messages.forEach((item, index) => {
    const run = activityRun(item);
    const last = out[out.length - 1];
    if (run === null) {
      out.push({ kind: 'message', item, index });
    } else if (
      last?.kind === 'fold' &&
      last.items[0].author.id === item.author.id &&
      activityRun(last.items[0]) === run
    ) {
      last.items.push(item);
    } else {
      out.push({ kind: 'fold', key: `fold-${item.message.id}`, items: [item], firstIndex: index });
    }
  });
  return out;
}
