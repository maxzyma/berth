import { readActivityTiming, type ActivityTiming } from '../agents/activity-timing.js';
import { reconcileCodexSelection } from './codex-selection.js';
import { withCodexScreenActivity } from './codex-screen.js';
import { prepareNativeState, observeNativeState, applyNativeState } from './native-state.js';
import { processLifetime } from '../process-owner.js';
import { applyLaunchEnvironment, captureProfile, profileEnvironment, profileKey, readProfile, type AgentProfile } from '../agents/profile.js';
import { withLock } from '../restore/lock.js';
import { nameCollision, COLLISION_HINT } from '../snapshot/identity.js';
import { startStagedPane, withPlaceholder } from './launch.js';
import { usableDirectory } from './directory.js';
import { wasClosed } from '../snapshot/lifecycle.js';
import { recoveryStatus, type RecoveryStatus } from '../restore/status.js';
import { generatedTitle, profiledTitleLookup } from '../agents/titles.js';
import { randomUUID } from 'node:crypto';
import { claudeHooksSilent } from '../agents/hook-silence.js';
import { agentSessionKey, sharedAgentSessionIssue, sharedAgentSessions } from './shared.js';
import { connections, type ConnectionInfo } from '../tmux/connections.js';
import { basename, join } from 'node:path';
import type { Context } from '../context.js';
import { BerthError, ExitCode } from '../errors.js';
import { launchCommand, recoveryOptionsRequired, requireAdapter } from '../agents/commands.js';
import type { SessionMeta } from '../tmux/client.js';
import { hooksInstalled, hookStatus, hookSetupGuidance, type HookStatus } from '../agents/hooks.js';
import { registeredHosts } from './hosts.js';
import { detectAgent, discover, sessionProducers } from './discover.js';
import { getAdapter } from '../agents/registry.js';
import { snapshotCreated, snapshotQuietly, takeSnapshot } from '../snapshot/take.js';
import { nameAgentSession, namesAgentSessions } from '../agents/naming.js';
import { presentState } from '../present/state.js';

/** One row of `berth ls` (implementation §2.2). */
export interface SessionRow extends RecoveryStatus {
  name: string;
  managed: boolean;
  agent: string;
  cwd: string;
  agentSessionId: string;
  origin: string;
  state: string;
  note: string;
  /** First line of the user's latest prompt (spec §4.2). */
  topic: string;
  activityTiming?: ActivityTiming;
  /** The last recorded prompt, reply or request, ISO time; orders the view (spec §6). */
  lastActivity?: string;
  /** Ephemeral visible-terminal excerpt; not agent session or recovery evidence. */
  terminalPreview?: string;
  attachedClients: number;
  connections?: ConnectionInfo[];
  agentSessionName?: string;
  /** A rename made in Berth has not reached the agent yet; the label is the new Berth session name meanwhile. */
  renamePending?: boolean;
  /** Opaque session identity (spec §4.4); a session without one yet falls back to its tmux identity. */
  id?: string;
  /** What the row is called, decided by the core (spec §4.4). */
  label?: string;
  /** The label is a title the agent generated, not a name. */
  labelGenerated?: boolean;
  /** The key frontends keep this session's state under. */
  stateKey?: string;
  bindingIssue?: string;
  ownerWorkspace?: string;
  live: boolean;
  /** Whether the agent's Berth hooks are installed (spec §4.2). */
  hooks: HookStatus;
  hookSetup?: string;
  profile?: AgentProfile;
  recoveryOptionsRequired?: boolean;
  /** A stopped session whose folder no longer exists (spec §6). */
  cwdMissing?: boolean;
  /** Installed hooks this live session no longer reports through (spec §4.2). */
  hooksSilent?: boolean;
  /** Other live Berth sessions bound to the same agent session (spec §4.2). */
  sharedWith?: string[];
}

export const ORIGINS = ['vscode', 'iterm2', 'none'] as const;

export function list(ctx: Context): SessionRow[] {
  const live = ctx.tmux.listSessions();
  const saved = ctx.store.newest()?.sessions ?? [];
  const title = profiledTitleLookup([...live.map((row) => ({ agent: row.meta.agent ?? '', agentSessionId: row.meta.agentSessionId ?? '', profile: readProfile(row.meta.agent ?? '', row.meta.profile) })), ...saved], ctx.env, join(ctx.config.stateDir, 'title-cache'));
  const clients = live.length ? connections(ctx.tmux, registeredHosts(ctx.config.stateDir), true) : new Map<string, ConnectionInfo[]>();
  const statuses = new Map<string, HookStatus>();
  const hooks = (agent: string, profile?: AgentProfile): HookStatus => {
    if (!agent || agent === 'shell') return 'none';
    if (!profile) return 'unknown';
    const key = profileKey(agent, profile);
    if (!statuses.has(key)) statuses.set(key, hookStatus(agent, profileEnvironment(agent, profile, ctx.env)));
    return statuses.get(key)!;
  };
  const meta = new Map(live.map((s) => [s.name, s.meta]));
  const shared = sharedAgentSessions(live);
  const silent = (row: SessionRow) => row.agent === 'claude' && row.hooks === 'installed' && !!row.agentSessionId && !!row.profile
    && claudeHooksSilent(row.cwd, row.agentSessionId, meta.get(row.name)?.topic ?? '', profileEnvironment('claude', row.profile, ctx.env), meta.get(row.name)?.boundAt);
  const rows: SessionRow[] = live.map((s) => ({
    name: s.name,
    id: s.meta.sid ?? `${s.serverStart}${s.sessionId}`,
    profile: readProfile(s.meta.agent ?? '', s.meta.profile),
    ...recoveryStatus(ctx.tmux, s.name, s.meta, s.exited),
    managed: Boolean(s.meta.agent),
    agent: s.meta.agent ?? '',
    cwd: s.meta.cwd ?? s.path,
    bindingIssue: nameCollision(ctx, s, saved) ? COLLISION_HINT : s.meta.bindingIssue,
    ownerWorkspace: s.meta.ownerWorkspace,
    agentSessionId: s.meta.agentSessionId ?? '',
    ...(s.meta.nameSync ? { renamePending: true } : {}),
    agentSessionName: title(s.meta.agent ?? '', s.meta.cwd ?? s.path, s.meta.agentSessionId ?? '', readProfile(s.meta.agent ?? '', s.meta.profile)),
    origin: s.meta.origin ?? (s.meta.agent ? 'none' : ''),
    state: s.meta.state ?? '',
    activityTiming: s.meta.bindingIssue ? undefined : readActivityTiming(s.meta.activityTiming, s.meta.state || ''),
    ...(s.meta.messageAt ? { lastActivity: s.meta.messageAt } : {}),
    note: s.meta.note ?? '',
    topic: s.meta.topic ?? '',
    attachedClients: clients.get(s.name)?.length ?? 0,
    connections: clients.get(s.name) ?? [],
    live: true,
    hooks: hooks(s.meta.agent ?? '', readProfile(s.meta.agent ?? '', s.meta.profile)),
  })).map((row) => silent(row) ? { ...row, hooksSilent: true } : row).map((row) => {
    const share = shared.get(row.name);
    if (!share) return row;
    return { ...row, sharedWith: share.with, ...(share.keeper !== row.name && !row.bindingIssue ? { bindingIssue: sharedAgentSessionIssue(share.keeper) } : {}) };
  });
  const liveNames = new Set(live.map((s) => s.name));
  const liveAgentSessions = new Set(live.map((s) => agentSessionKey(s.meta.agent, s.meta.agentSessionId)).filter(Boolean));
  for (const s of saved) {
    // A stopped record whose agent session runs live elsewhere would start it twice.
    if (liveNames.has(s.name) || wasClosed(ctx, s) || liveAgentSessions.has(agentSessionKey(s.agent, s.agentSessionId))) continue;
    rows.push({ ...s, id: s.sid ?? s.name, ...(usableDirectory(s.cwd) ? {} : { cwdMissing: true }), recoveryOptionsRequired: recoveryOptionsRequired(s.agent, s.argv, s.argvVerified), agentSessionName: title(s.agent, s.cwd, s.agentSessionId, readProfile(s.agent, s.profile)), managed: true, state: '', note: '', topic: '', attachedClients: 0, live: false, hooks: hooks(s.agent, readProfile(s.agent, s.profile)) });
  }
  const cache = join(ctx.config.stateDir, 'title-cache');
  return rows.map((row) => row.hooks === 'installed' ? { ...row, hookSetup: hookSetupGuidance(row.agent) } : row).map((row) => ({
    ...row,
    ...rowLabel(ctx.config.unifiedNames, row, row.profile ? profileEnvironment(row.agent, row.profile, ctx.env) : undefined, cache),
    // The release switch's second reading point: state stays under the name while it is off.
    stateKey: ctx.config.unifiedNames ? row.id ?? row.name : row.name,
  }));
}

/** The one place a row's label is decided (spec §4.4): a rename not yet delivered, a set name, a generated one, else the Berth session name. */
export function rowLabel(unified: boolean, row: Pick<SessionRow, 'name' | 'agent' | 'cwd' | 'agentSessionId' | 'agentSessionName' | 'renamePending'>, env?: NodeJS.ProcessEnv, cacheDir?: string): { label: string; labelGenerated?: true } {
  if (!unified || row.renamePending) return { label: row.name };
  if (row.agentSessionName) return { label: row.agentSessionName };
  const generated = env && row.agentSessionId ? generatedTitle(row.agent, row.cwd, row.agentSessionId, env, cacheDir) : undefined;
  return generated ? { label: generated, labelGenerated: true } : { label: row.name };
}

/** Reconcile discovery and externally renamed live sessions before presenting inventory. */
export function inventory(ctx: Context, options: { paced?: boolean } = {}): SessionRow[] {
  const due = !options.paced || discoveryDue(ctx);
  if (due) ctx.tmux.run(['set-option', '-g', DISCOVERED_AT, String(Date.now())], true);
  const candidates = withLock(ctx.config.stateDir, () => prepareNativeState(ctx, due));
  const observations = observeNativeState(ctx, candidates);
  withLock(ctx.config.stateDir, () => {
    applyNativeState(ctx, observations);
    inventoryLocked(ctx, due);
  });
  reconcileCodexSelection(ctx);
  return withCodexScreenActivity(ctx, list(ctx));
}

/**
 * A paced listing (a frontend's timer) runs discovery and the Claude activity
 * query at most this often per tmux server, however many frontends poll it
 * (spec §4.3). The time is kept on the server, so they share one pace.
 */
const DISCOVERY_INTERVAL_MS = 10_000;
const DISCOVERED_AT = '@berth_discoveredAt';

function discoveryDue(ctx: Context): boolean {
  const at = Number(ctx.tmux.run(['show-options', '-gqv', DISCOVERED_AT], true).stdout.trim());
  const age = Date.now() - at;
  return !(age >= 0 && age < DISCOVERY_INTERVAL_MS);
}

function inventoryLocked(ctx: Context, discoverNow: boolean): void {
  const adopted = discoverNow ? discover(ctx) : [];
  const live = ctx.tmux.listSessions();
  const server = live[0]?.serverStart;
  const records = ctx.store.newest()?.sessions ?? [];
  // A snapshot leaves out a live session whose name a stopped one reserves; asking for one would never settle (spec §5.3).
  const current = live.filter((session) => session.meta.agent && !nameCollision(ctx, session, records)).map((session) => session.name).sort();
  const saved = records.filter((session) => session.serverStart === server).map((session) => session.name).sort();
  if (adopted.length || (server && current.some((name) => !saved.includes(name)))) takeSnapshot(ctx);
}

/**
 * Why tmux would not keep this name unchanged, if it would not (spec §4.2.1):
 * tmux rejects `:` and `.`; control characters and surrounding spaces are refused
 * because they cannot be seen in a title. Any other character, including CJK, is kept.
 */
export function sessionNameIssue(name: string): string | undefined {
  if (!name.trim()) return 'Enter a name.';
  if (name !== name.trim()) return 'Remove spaces at the start or end.';
  if (/[:.]/.test(name)) return 'tmux does not allow : or . in session names.';
  if (/[\u0000-\u001f\u007f]/.test(name)) return 'Remove control characters.';
  return undefined;
}

/** A chosen name with what tmux would refuse replaced by `-`. */
export function suggestSessionName(raw: string): string {
  return raw.replace(/[:.\u0000-\u001f\u007f]+/g, '-').trim().replace(/^-+|-+$/g, '') || 'session';
}

/** Generated default names (from a folder) stay within `[A-Za-z0-9_-]`. */
export function sanitizeName(raw: string): string {
  const cleaned = raw.replace(/[^A-Za-z0-9_-]+/g, '-').replace(/^-+|-+$/g, '');
  return cleaned || 'session';
}

/** Default name from the cwd's basename; suffix -2, -3, … on collision with any live session. */
export function uniqueName(ctx: Context, base: string): string {
  const taken = new Set([...ctx.tmux.listSessions(), ...(ctx.store.newest()?.sessions ?? [])].map((s) => s.name));
  const name = sanitizeName(base);
  if (!taken.has(name)) return name;
  for (let n = 2; ; n++) if (!taken.has(`${name}-${n}`)) return `${name}-${n}`;
}

export function checkOrigin(origin: string): string {
  if (!(ORIGINS as readonly string[]).includes(origin)) {
    throw new BerthError(`origin must be one of ${ORIGINS.join(', ')}`, ExitCode.usage);
  }
  return origin;
}

export interface NewOptions {
  agent: string;
  cwd: string;
  name?: string;
  origin?: string;
  extraArgs?: string[];
  ownerWorkspace?: string;
}

export function create(ctx: Context, options: NewOptions): string {
  return withLock(ctx.config.stateDir, () => createLocked(ctx, options));
}

function createLocked(ctx: Context, options: NewOptions): string {
  const adapter = requireAdapter(options.agent);
  const name = options.name ? (sessionNameIssue(options.name) ? suggestSessionName(options.name) : options.name) : uniqueName(ctx, basename(options.cwd));
  if (ctx.tmux.hasSession(name) || ctx.store.newest()?.sessions.some((saved) => saved.name === name && !wasClosed(ctx, saved))) {
    throw new BerthError(`session name is already reserved: ${name}; resume or forget the stopped agent session first`, ExitCode.usage);
  }
  const command = launchCommand({ adapter, name, named: !!options.name, cwd: options.cwd, extraArgs: options.extraArgs, overrides: ctx.config.agents });
  const origin = checkOrigin(options.origin ?? 'none');
  if (!usableDirectory(options.cwd)) throw new BerthError('Choose an existing accessible folder.', ExitCode.usage);
  const profile = adapter.id === 'shell' ? undefined : captureProfile(adapter.id, ctx.env);
  return withPlaceholder(ctx, name, options.cwd, () => {
    if (profile) applyLaunchEnvironment(ctx, name, adapter.id, profile);
    ctx.tmux.setMeta(name, {
      agent: adapter.id,
      profile: profile ? JSON.stringify(profile) : undefined,
      cwd: options.cwd,
      argv: command, argvVerified: '1',
      origin,
      ownerWorkspace: options.ownerWorkspace,
      sid: randomUUID(),
    });
    ctx.tmux.setTitle(name);
    if (options.agent !== 'shell') ctx.tmux.keepFailedPane(name);
    startStagedPane(ctx, name, command);
    snapshotCreated(ctx, name);
    return name;
  });
}

export function requireLive(ctx: Context, name: string): void {
  if (!ctx.tmux.hasSession(name)) throw new BerthError(`no such session: ${name}`, ExitCode.notFound);
}

/**
 * Make a live session managed. Its directory is the one it records, else the
 * active pane's current directory (a launcher may have changed into the
 * project), else the session's start directory.
 */
export function adopt(ctx: Context, name: string, agent: string, origin?: string): void {
  return withLock(ctx.config.stateDir, () => adoptLocked(ctx, name, agent, origin));
}

/** How a custom launcher's session was settled (spec §5.2). */
export type LaunchSettlement = 'predates-launch' | 'missing' | 'settled';

/**
 * Settle a session a custom launcher attached. Only a session created by this
 * launch counts. Without Berth metadata it is adopted with `agent`, else the
 * agent running in it; metadata the launcher stamped is kept.
 */
export function adoptLaunched(ctx: Context, session: string, launch: { agent?: string; startedAt: number; origin: string }): LaunchSettlement {
  // Session times have one-second resolution; allow for rounding and clock skew.
  const created = Number(ctx.tmux.run(['display-message', '-p', '-t', `=${session}:`, '#{session_created}'], true).stdout.trim()) * 1000;
  if (!created || created < launch.startedAt - 2000) return 'predates-launch';
  // Reading the pane's process stays outside the lock; the metadata decision does not,
  // so an agent stamped meanwhile is kept rather than replaced.
  const agent = launch.agent || detectAgent(ctx, session)?.agent;
  const settled = withLock(ctx.config.stateDir, (): LaunchSettlement => {
    const live = ctx.tmux.listSessions().find((s) => s.name === session);
    if (!live) return 'missing';
    if (!live.meta.agent && agent) adoptLocked(ctx, session, agent, launch.origin);
    else if (live.meta.agent) stampLocked(ctx, session, { origin: launch.origin });
    return 'settled';
  });
  if (settled === 'settled') ctx.tmux.setTitle(session);
  return settled;
}

function adoptLocked(ctx: Context, name: string, agent: string, origin?: string): void {
  requireLive(ctx, name);
  const adapter = requireAdapter(agent);
  const live = ctx.tmux.listSessions().find((s) => s.name === name);
  const changingAgent = Boolean(live?.meta.agent && live.meta.agent !== agent);
  const producers = sessionProducers(ctx, name);
  if (producers.some((producer) => producer.argvIssue)) throw new BerthError(producers.find((producer) => producer.argvIssue)!.argvIssue!);
  const lifetime = producers[0] ? processLifetime(producers[0].pid)?.key : undefined;
  const resetBinding = Boolean(live?.meta.bindingIssue || changingAgent || (lifetime && live?.meta.agentSessionId && live.meta.producerLifetime !== lifetime));
  if (producers.length > 1 || (producers.length === 1 && producers[0].agent !== agent)) {
    throw new BerthError('Selected agent does not match the independent producer in this session.', ExitCode.usage);
  }
  if (live?.meta.bindingIssue && (producers.length !== 1 || producers[0].agent !== agent)) {
    throw new BerthError('Separate independent agents into their own sessions before adopting again.', ExitCode.usage);
  }
  ctx.tmux.setMeta(name, {
    ...(resetBinding ? { bindingIssue: '', producerPane: producers[0]?.pane ?? '', producerLifetime: lifetime ?? '', restoreSource: '', profile: '', agentSessionId: '', state: '', topic: '', note: '', recovery: '', recoveryAt: '', recoveryDetail: '' } : {}),
    argvVerified: producers[0] ? '1' : (changingAgent ? '' : live?.meta.argvVerified),
    agent: adapter.id,
    sid: live?.meta.sid ?? randomUUID(),
    cwd: producers[0]?.cwd ?? live?.meta.cwd ?? ctx.tmux.paneCurrentPath(name) ?? live?.path ?? '',
    argv: producers[0]?.argv ?? (changingAgent ? undefined : live?.meta.argv) ?? adapter.launch.replace(/\{\w+\}/g, '').trim(),
    origin: checkOrigin(origin ?? live?.meta.origin ?? 'none'),
  });
  ctx.tmux.setTitle(name);
  snapshotQuietly(ctx);
}

/**
 * Type one line into the session's agent, only after the user confirms it
 * (command naming, spec §4.2.1). It goes to the pane of the single verified
 * producer, never to whichever pane is active, and is refused while the agent
 * is working or waiting, where typed text would be taken as an answer.
 */
export function sendAgentLine(ctx: Context, name: string, agent: string, line: string): void {
  requireLive(ctx, name);
  if (/[\u0000-\u001f\u007f]/.test(line)) throw new BerthError('A line to send cannot contain control characters.', ExitCode.usage);
  const state = ctx.tmux.listSessions().find((session) => session.name === name)?.meta.state;
  if (state === 'working' || state === 'waiting') throw new BerthError(`The agent in ${name} is busy; try again when it is idle.`);
  const producers = sessionProducers(ctx, name);
  if (producers.length !== 1 || producers[0].agent !== agent) throw new BerthError(`No single ${agent} process is running in ${name}.`);
  ctx.tmux.run(['send-keys', '-t', producers[0].pane, '-l', line]);
  ctx.tmux.run(['send-keys', '-t', producers[0].pane, 'Enter']);
}

/** Rename live identity and its recovery record before hosts update their references. */
export function rename(ctx: Context, from: string, to: string): void {
  withLock(ctx.config.stateDir, () => renameLocked(ctx, from, to));
  // Protocol naming is best effort and never blocks or fails the rename.
  void nameAgentSession(ctx, to).catch(() => false);
}

function renameLocked(ctx: Context, from: string, to: string): void {
  requireLive(ctx, from);
  const issue = sessionNameIssue(to);
  if (issue) throw new BerthError(`invalid session name: ${issue}`, ExitCode.usage);
  if (from === to) return;
  if (ctx.tmux.hasSession(to) || ctx.store.newest()?.sessions.some((s) => s.name === to)) {
    throw new BerthError(`session already exists: ${to}`, ExitCode.usage);
  }
  const live = ctx.tmux.listSessions().find((session) => session.name === from)!;
  const collision = nameCollision(ctx, live, ctx.store.newest()?.sessions ?? []);
  ctx.tmux.renameSession(from, to);
  try {
    takeSnapshot(ctx, new Date(), collision ? [] : [from], collision ? [collision] : [], {});
  } catch (error) {
    ctx.tmux.renameSession(to, from);
    snapshotQuietly(ctx);
    throw error;
  }
  // The agent's own session name follows by protocol or its next hook (spec §4.2.1),
  // only from the Berth session that keeps a shared agent session (spec §4.2).
  const share = sharedAgentSessions(ctx.tmux.listSessions()).get(to);
  // The pending rename remembers the name it replaced, to tell a later title set in the agent.
  if (namesAgentSessions(live.meta.agent) && (!share || share.keeper === to)) ctx.tmux.setMeta(to, { nameSync: from });
}

/**
 * The session takes the title a person gave its agent session, or a default
 * name when the agent session has none (spec §4.2.1). Returns the name in use.
 */
export function followTitle(ctx: Context, session: string, title: string, cwd: string): string {
  const base = title ? (sessionNameIssue(title) ? suggestSessionName(title) : title) : sanitizeName(basename(cwd));
  // A numbered form of the same name already follows it.
  if (session === base || (session.startsWith(`${base}-`) && /^\d+$/.test(session.slice(base.length + 1)))) return session;
  const taken = new Set([...ctx.tmux.listSessions(), ...(ctx.store.newest()?.sessions ?? [])].map((s) => s.name));
  let to = base;
  for (let n = 2; taken.has(to); n++) to = `${base}-${n}`;
  renameLocked(ctx, session, to);
  ctx.tmux.setMeta(to, { nameSync: '' });
  return to;
}

/** Intentional end must not be mistaken for the last server disappearing. */
export function end(ctx: Context, name: string): void {
  return withLock(ctx.config.stateDir, () => endLocked(ctx, name));
}

function endLocked(ctx: Context, name: string): void {
  requireLive(ctx, name);
  const live = ctx.tmux.listSessions().find((session) => session.name === name)!;
  const collision = nameCollision(ctx, live, ctx.store.newest()?.sessions ?? []);
  ctx.tmux.killSession(name);
  takeSnapshot(ctx, new Date(), collision ? [] : [name], collision ? [collision] : []);
}

/** Give up a stopped session: it is no longer restored or listed (spec §5.3). */
export function forget(ctx: Context, name: string): void {
  return withLock(ctx.config.stateDir, () => forgetLocked(ctx, name));
}

function forgetLocked(ctx: Context, name: string): void {
  if (ctx.tmux.hasSession(name)) throw new BerthError(`${name} is running; end it instead`, ExitCode.usage);
  if (!ctx.store.newest()?.sessions.some((s) => s.name === name)) throw new BerthError(`no stopped session ${name}`, ExitCode.notFound);
  takeSnapshot(ctx, new Date(), [name]);
}

const STAMPABLE = new Set(['agent', 'cwd', 'argv', 'agentSessionId', 'origin', 'state', 'note', 'topic', 'ownerWorkspace']);

export function stamp(ctx: Context, name: string, values: Record<string, string>): void {
  return withLock(ctx.config.stateDir, () => stampLocked(ctx, name, values));
}

function stampLocked(ctx: Context, name: string, values: Record<string, string>): void {
  requireLive(ctx, name);
  let meta: SessionMeta = {};
  for (const [key, value] of Object.entries(values)) {
    if (!STAMPABLE.has(key)) throw new BerthError(`cannot stamp ${key}`, ExitCode.usage);
    if (key === 'origin') checkOrigin(value);
    if (key === 'agent') requireAdapter(value);
    meta = { ...meta, [key]: value };
  }
  if (meta.argv !== undefined) meta = { ...meta, argvVerified: '1' };
  const prior = ctx.tmux.listSessions().find((session) => session.name === name)?.meta;
  if (meta.agent && prior?.agent && meta.agent !== prior.agent) adoptLocked(ctx, name, meta.agent, meta.origin);
  if (meta.agentSessionId !== undefined && meta.agentSessionId !== prior?.agentSessionId) {
    meta = { ...meta, recovery: '', recoveryAt: '', recoveryDetail: '', state: meta.state ?? '', note: meta.note ?? '', topic: meta.topic ?? '' };
  }
  if (meta.agentSessionId) {
    const agent = meta.agent ?? prior?.agent;
    if (agent && agent !== 'shell') {
      const producers = sessionProducers(ctx, name);
      if (producers.length > 1 || (producers[0] && producers[0].agent !== agent)) throw new BerthError('Cannot bind an agent session to an incompatible producer.');
      meta = { ...meta, profile: JSON.stringify(captureProfile(agent, ctx.env)), ...(producers[0] ? {
        producerPane: producers[0].pane, producerLifetime: processLifetime(producers[0].pid)?.key,
      } : {}) };
    }
  }
  ctx.tmux.setMeta(name, meta);
  // A state change shows on attached terminals whoever reports it (spec §6, §7).
  if (meta.state !== undefined) {
    const note = meta.note ?? ctx.tmux.listSessions().find((s) => s.name === name)?.meta.note;
    presentState(ctx.tmux, name, meta.state, { note });
  }
  // What a restore needs changed: record it now, not at the next session event.
  // Re-stamping what the session already has (every click in a frontend does) changes nothing to record (spec §5.3).
  const changed = (k: keyof SessionMeta) => k in meta && (meta[k] ?? '') !== (prior?.[k] ?? ''); // tmux reads an empty value back as unset
  if ((['agent', 'cwd', 'argv', 'argvVerified', 'agentSessionId', 'profile', 'origin', 'ownerWorkspace'] as const).some(changed)) snapshotQuietly(ctx);
}

/** Note that marks a waiting state raised by a terminal bell rather than a hook. */
export const BELL_NOTE = 'bell';

/**
 * A terminal bell from a managed session (tmux alert-bell). Agents without
 * Berth hooks get state `waiting`, so every agent can ask for attention; for
 * agents with complete waiting hooks and no independent hook trust gate,
 * the bell is ignored. Existing explicit waiting information is preserved. Returns whether the state changed.
 */
export function bellRang(ctx: Context, name: string, env = process.env): boolean {
  const live = ctx.tmux.listSessions().find((s) => s.name === name);
  const agent = live?.meta.agent;
  if (!agent) return false;
  const adapter = getAdapter(agent);
  const profile = readProfile(agent, live?.meta.profile);
  if (live?.meta.state === 'waiting' && live.meta.note !== BELL_NOTE) return false;
  if (!adapter?.requiresHookTrust && adapter?.events.waiting.length && profile && hooksInstalled(agent, profileEnvironment(agent, profile, env))) return false;
  stamp(ctx, name, { state: 'waiting', note: BELL_NOTE });
  return true;
}

/** Seeing a session answers its bell: clear a bell-raised waiting state. */
export function clearBell(ctx: Context, name: string): void {
  withLock(ctx.config.stateDir, () => {
    const live = ctx.tmux.listSessions().find((s) => s.name === name);
    if (live?.meta.state === 'waiting' && live.meta.note === BELL_NOTE) stamp(ctx, name, { state: '', note: '' });
  }, 3000);
}
