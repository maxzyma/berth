/**
 * The agent session used to be called a conversation (spec §4). This file
 * moves data an earlier release left on the machine to today's names: tmux
 * options and snapshots, which hold bindings that cannot be recreated. Callers
 * are marked `legacy-names`. Nothing is written or output under the earlier
 * names.
 *
 * @deprecated Delete this file and the marked calls in REMOVE_IN;
 * `test/legacy-names.test.ts` fails once the package reaches that version.
 */
export const REMOVE_IN = '0.7.0';

const OLD = 'conversation';
const NEW = 'agentSessionId';

/** The tmux option suffix an earlier release wrote a metadata key under, if it differs. */
export function earlierOption(key: string): string | undefined {
  return key === NEW ? OLD : undefined;
}

/** A stored record with today's field names. */
export function fromStored<T extends object>(record: T): T {
  const { [OLD]: old, ...rest } = record as T & { [OLD]?: unknown };
  return (typeof old === 'string' ? { ...rest, [NEW]: old } : rest) as T;
}
