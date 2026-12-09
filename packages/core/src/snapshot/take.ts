import { readProfile } from '../agents/profile.js';
import { conversationKey, sharedConversationIssue, sharedConversations } from '../registry/shared.js';
import { nameCollision } from './identity.js';
import { watchClosures, closure } from './lifecycle.js';
import { recoveryStatus } from '../restore/status.js';
import type { Context } from '../context.js';
import { KNOWN_FIELDS, type SnapshotSession, type StoredSnapshot } from './store.js';
import { withLock } from '../restore/lock.js';
import { discover } from '../registry/discover.js';

/** Snapshot, never throwing: for callers whose own work must not fail on it. */
export function snapshotQuietly(ctx: Context): void {
  try {
    takeSnapshot(ctx);
  } catch {
    // The next change or hook snapshots again.
  }
}

/**
 * A change snapshot (spec §5.3) for a Berth transaction that changed one
 * session: it records every managed session like a full snapshot, captures
 * only `capture`'s scrollback, keeps the newest saved scrollback of every other
 * live session with the same identity, and leaves discovery to the next full
 * snapshot.
 */
export interface ChangeScope { capture?: string }

/** The snapshot a creation requires, never throwing, like snapshotQuietly. */
export function snapshotCreated(ctx: Context, name: string): void {
  try {
    takeSnapshot(ctx, undefined, [], [], { capture: name });
  } catch {
    // The next change or hook snapshots again.
  }
}

/** Manage sessions found running an agent, and snapshot when there were any. */
export function adoptDiscovered(ctx: Context): string[] {
  const found = discover(ctx);
  if (found.length) snapshotQuietly(ctx);
  return found;
}

/**
 * Record every managed live session, and carry forward the sessions still
 * waiting to be restored (spec §5.3): those the previous snapshot saw in an
 * earlier tmux server, gone since because that server ended, and not
 * forgotten. A session missing from the same server ended on purpose (exit,
 * kill) and is dropped. Returns the snapshot directory.
 */
export function takeSnapshot(ctx: Context, now?: Date, forget: readonly string[] = [], pending: readonly SnapshotSession[] = [], change?: ChangeScope): string {
  return withLock(ctx.config.stateDir, () => collectSnapshot(ctx, now ?? new Date(), forget, pending, change));
}

function collectSnapshot(ctx: Context, now: Date, forget: readonly string[], pending: readonly SnapshotSession[], change?: ChangeScope): string {
  const sessions: SnapshotSession[] = [];
  watchClosures(ctx);
  if (!change) discover(ctx);
  const live = ctx.tmux.listSessions();
  const serverStart = live[0]?.serverStart;
  const previous = ctx.store.newest();
  const collisions = new Set(live.filter((session) => nameCollision(ctx, session, previous?.sessions ?? [])).map((session) => session.name));
  const shared = sharedConversations(live);
  for (const s of live) {
    if (!s.meta.agent || collisions.has(s.name)) continue;
    const cwd = s.meta.cwd ?? s.path;
    const conversation = s.meta.conversation ?? '';
    sessions.push({ profile: readProfile(s.meta.agent, s.meta.profile), ...recoveryStatus(ctx.tmux, s.name, s.meta, s.exited), ...(s.meta.ownerWorkspace ? { ownerWorkspace: s.meta.ownerWorkspace } : {}), ...(s.meta.followsTitle ? { followsTitle: true } : {}), ...(s.meta.sid ? { sid: s.meta.sid } : {}), name: s.name, cwd, agent: s.meta.agent, argv: s.meta.argv ?? '', argvVerified: s.meta.argvVerified === '1', conversation, origin: s.meta.origin ?? 'none', serverStart: s.serverStart, sessionId: s.sessionId, ...(s.meta.bindingIssue ? { bindingIssue: s.meta.bindingIssue } : {}) });
    // Only the Berth session that keeps a shared agent conversation recovers it (spec §4.2).
    const share = shared.get(s.name);
    // A record is rewritten from live state; what a newer Berth recorded for this session is kept (spec §5.3).
    const before = previous?.sessions.find((old) => !!old.sessionId && old.serverStart === s.serverStart && old.sessionId === s.sessionId);
    const unknown = Object.fromEntries(Object.entries(before ?? {}).filter(([key]) => !KNOWN_FIELDS.has(key)));
    const saved = { ...unknown, ...sessions[sessions.length - 1] };
    sessions[sessions.length - 1] = share && share.keeper !== s.name && !saved.bindingIssue ? { ...saved, bindingIssue: sharedConversationIssue(share.keeper) } : saved;
  }
  const liveConversations = new Set(live.map((s) => conversationKey(s.meta.agent, s.meta.conversation)).filter(Boolean));
  const liveNames = new Set(live.filter((s) => !collisions.has(s.name)).map((s) => s.name));
  const pendingNames = new Set(pending.map((session) => session.name));
  const records = [...pending, ...(previous?.sessions ?? []).filter((session) => !pendingNames.has(session.name))];
  for (const old of records) {
    const closed = pendingNames.has(old.name) ? 'none' : closure(ctx, old);
    if (liveNames.has(old.name) || forget.includes(old.name) || closed === 'settled') continue;
    // A stopped record whose agent conversation runs live elsewhere would start it twice (spec §4.2).
    if (liveConversations.has(conversationKey(old.agent, old.conversation))) continue;
    // Older snapshots do not say which server they saw: keep the old behaviour.
    // A closure still settling keeps its record: a shutdown looks the same until the server outlives it (spec §5.3).
    if (closed !== 'settling' && !pendingNames.has(old.name) && !collisions.has(old.name) && !old.retained && old.recovery !== 'failed' && (!old.serverStart || old.serverStart === serverStart)) continue;
    sessions.push(collisions.has(old.name) || pendingNames.has(old.name) ? { ...old, retained: true } : old);
  }
  const scrollback = Object.fromEntries(sessions.flatMap((session): [string, string][] => {
    if (liveNames.has(session.name)) {
      const saved = change && session.name !== change.capture ? savedScrollback(ctx, previous, session) : undefined;
      return [[session.name, saved ?? ctx.tmux.capturePane(session.name, ctx.config.scrollbackLines)]];
    }
    const text = previous ? ctx.store.optionalScrollback(previous.dir, session.name) : undefined;
    return text === undefined ? [] : [[session.name, text]];
  }));
  const dir = ctx.store.write(sessions, scrollback, now);
  ctx.store.prune(ctx.config.retention);
  return dir;
}

/** Scrollback the previous snapshot saved for this same live session, under any name; any doubt captures it again. */
function savedScrollback(ctx: Context, previous: StoredSnapshot | undefined, session: SnapshotSession): string | undefined {
  if (!previous || !session.sessionId || !session.serverStart) return undefined;
  const record = previous.sessions.find((saved) => saved.sessionId === session.sessionId && saved.serverStart === session.serverStart);
  if (!record) return undefined;
  try { return ctx.store.optionalScrollback(previous.dir, record.name); }
  catch { return undefined; }
}
