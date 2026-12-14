import { hookActivityTiming } from './activity-timing.js';
import { copilotCursor } from './copilot-state.js';
import { lateBindingId } from './late-binding.js';
import { processLifetime } from '../process-owner.js';
import { captureProfile, profileKey, readProfile } from './profile.js';
import { withLock } from '../restore/lock.js';
import { BerthError, ExitCode } from '../errors.js';
import { shellQuote } from '../shell.js';
import { Tmux } from '../tmux/client.js';
import { presentState } from '../present/state.js';
import { createContext } from '../context.js';
import { discover, hookOwner, processes, sessionProducers, PRODUCER_CHANGED, BINDING_UNVERIFIED } from '../registry/discover.js';
import { snapshotQuietly } from '../snapshot/take.js';
import { nameAgentSession } from './naming.js';
import { followTitle, rowLabel } from '../registry/sessions.js';
import { agentSessionName } from './titles.js';
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { requireAdapter } from './commands.js';
import { getAdapter, stateForEvent, type Adapter } from './registry.js';
import { inspectHooks, inspectHookTarget, type HookTarget } from './hook-health.js';
import { promptTopic } from './hook-silence.js';
export type { HookTarget } from './hook-health.js';
import { hookFormat, MARKER, titleCommandFile } from './hook-files.js';

function hookEvents(adapter: Adapter): string[] {
  return [...new Set(Object.values(adapter.events).flat())];
}

function targetOf(adapter: Adapter) {
  if (!adapter.hookTarget) throw new BerthError(`${adapter.displayName} has no hook integration`, ExitCode.usage);
  return adapter.hookTarget;
}

/** Command an agent runs for an event: `BERTH_HOOK=1 <node> <cli> hook <agent> <event>`. */
export function hookCommand(cliPath: string, agent: string, event: string): string {
  const runtimeMode = process.env.ELECTRON_RUN_AS_NODE === '1' ? 'ELECTRON_RUN_AS_NODE=1 ' : '';
  return `${MARKER} ${runtimeMode}${shellQuote(process.execPath)} ${shellQuote(cliPath)} hook ${agent} ${shellQuote(event)}`;
}

export function installHooks(agentId: string, cliPath: string, env = process.env): string {
  const adapter = requireAdapter(agentId);
  const format = hookFormat(targetOf(adapter), cliPath);
  const file = format.file(env);
  format.install(file, hookEvents(adapter), (event) => hookCommand(cliPath, adapter.id, event), adapter);
  if (inspectHooks(adapter, env) !== 'installed') throw new BerthError(`Hooks were written to ${file}, but configuration remains incomplete, disabled, or its runtime is unavailable. Inspect this file before retrying.`);
  return file;
}

export function uninstallHooks(agentId: string, env = process.env): string {
  const format = hookFormat(targetOf(requireAdapter(agentId)));
  const file = format.file(env);
  format.uninstall(file);
  return file;
}

export function hooksInstalled(agentId: string, env = process.env): boolean {
  const adapter = requireAdapter(agentId);
  if (!adapter.hookTarget) return false;
  return inspectHooks(adapter, env) === 'installed';
}

export type HookStatus = 'installed' | 'missing' | 'broken' | 'none' | 'unknown';

/** Whether an agent's hooks are installed; `none` when Berth has no hooks for it. */
export function hookStatus(agentId: string, env = process.env): HookStatus {
  const adapter = getAdapter(agentId);
  if (!adapter?.hookTarget) return 'none';
  try {
    return inspectHooks(adapter, env);
  } catch {
    return 'missing';
  }
}

/** The runtime and CLI an agent's installed Berth hooks run, if any. */
export function hookTarget(agentId: string, env = process.env): HookTarget | undefined {
  const adapter = getAdapter(agentId);
  return adapter ? inspectHookTarget(adapter, env) : undefined;
}

/** Agent-owned activation that writing a hook file cannot complete. */
export function hookSetupGuidance(agentId: string): string | undefined {
  return agentId === 'codex'
    ? 'Codex manages hook trust in /hooks. Review new or changed Berth hooks there before they can run.'
    : undefined;
}

export function hookInstallNotice(agentId: string, file: string): string {
  const name = getAdapter(agentId)?.displayName ?? agentId;
  // Said once at installation; it asks nothing of the user afterwards.
  const shared = agentId === 'antigravity' ? ` The Antigravity app and IDE load this file too; outside tmux the hooks do nothing. The CLI's title command (${titleCommandFile(file)}) now reports its state to Berth.` : '';
  return `Berth: ${name} hook configuration installed (${file}).${hookSetupGuidance(agentId) ? ` ${hookSetupGuidance(agentId)}` : ''}${shared}`;
}

/** What a user is told when an agent in use has no hooks (spec §4.2). */
export function hookHint(agentId: string): string {
  const name = getAdapter(agentId)?.displayName ?? agentId;
  return `Berth: ${name} hooks are not installed. State updates and future agent session binding may be unavailable. Run: berth hooks install ${agentId}`;
}

/** Passed from `metaForEvent` to the handler, never stored: every subagent is idle. */
const SUBAGENTS_IDLE = 'subagentsIdle';
/** Passed from `metaForEvent` to the handler, never stored: the state is the agent's own snapshot. */
const SNAPSHOT = 'snapshot';

/** The agent session an event belongs to. Antigravity names the root conversation; a subagent's own ID is not a binding (spec §4.3). */
export function payloadSessionId(payload: Record<string, unknown>): unknown {
  return payload.rootConversationId ?? payload.session_id ?? payload.sessionId ?? payload.sessionID ?? payload.conversation_id ?? payload.conversationId;
}

/** What a hook event changes on the session, or nothing when the event does not matter. */
export function metaForEvent(adapter: Adapter, event: string, payload: Record<string, unknown>): Record<string, string> {
  if (adapter.snapshot?.event === event) {
    const reported = adapter.snapshot.state(payload);
    return reported === undefined ? {} : { [SNAPSHOT]: '1', state: reported };
  }
  const meta: Record<string, string> = {};
  const id = payloadSessionId(payload);
  if (adapter.events.start.includes(event) && typeof id === 'string' && id) meta.agentSessionId = id;
  let state = stateForEvent(adapter, event);
  // Some agents also notify for idle reminders; only a permission request means waiting.
  if (state === 'waiting' && adapter.waitingWhen && !adapter.waitingWhen(payload, event)) state = undefined;
  // With subagents, a conversation's own end is not the turn's end (measured on Antigravity CLI 1.5.27, spec §4.3):
  // the root may stop first and wait (`fullyIdle` false), or a subagent may stop while the root is mid-request.
  const rooted = typeof payload.rootConversationId === 'string' && typeof payload.conversationId === 'string';
  const child = rooted && payload.conversationId !== payload.rootConversationId;
  if (rooted && adapter.events.done.includes(event)) {
    if (child) {
      // Ends the turn only when the root already stopped to wait; the handler checks that.
      return payload.fullyIdle === true ? { [SUBAGENTS_IDLE]: '1' } : {};
    }
    if (payload.fullyIdle === false) return { awaitingSubagents: '1' };
  }
  if (state !== undefined && adapter.idleWhen?.(event, payload)) state = '';
  if (state !== undefined) meta.state = state;
  if (state !== undefined && rooted && !child) meta.awaitingSubagents = '';
  // Latest notification text, shown in session lists (spec §6). A new state
  // replaces it, so a finished session never shows an old permission request.
  if (state !== undefined) {
    const input = payload.tool_input;
    const description = input && typeof input === 'object' && 'description' in input ? input.description : undefined;
    const message = typeof payload.message === 'string' && payload.message.trim() ? payload.message
      : state === 'waiting' && typeof description === 'string' ? description
        : state === 'waiting' && typeof payload.tool_name === 'string' ? `Approval requested: ${payload.tool_name}` : '';
    meta.note = state === '' ? '' : message.trim().slice(0, 200);
  }
  // The session's subtitle: the first line of the prompt the user just sent (spec §4.2).
  // Text the agent injects itself (`<task-notification>`, `<command-name>`…) is not the user's.
  const prompt = payload.prompt ?? payload.lastUserInput;
  if (state === 'working' && typeof prompt === 'string') {
    const topic = promptTopic(prompt);
    if (topic) meta.topic = topic;
  }
  return meta;
}

/**
 * Handle `berth hook <agent> <event>` inside an agent's pane. Never fails the
 * agent: problems are swallowed and the function returns what it stamped.
 */
/** What a hook returns to its agent, beyond the session metadata it records. */
export interface HookReply { sessionTitle?: string; paneTitle?: string }

/** A SessionStart title applies only for these sources (Claude Code hooks reference). */
const TITLE_SOURCES = ['startup', 'resume', 'fork'];

export function handleHook(agentId: string, event: string, stdin: string, env = process.env, reply: HookReply = {}): Record<string, string> {
  try {
    const adapter = requireAdapter(agentId);
    const pane = env.TMUX_PANE;
    const socketPath = env.TMUX?.split(',')[0];
    if (!pane || !socketPath) return {};
    let payload: Record<string, unknown> = {};
    try {
      payload = stdin.trim() ? (JSON.parse(stdin) as Record<string, unknown>) : {};
    } catch {
      payload = {};
    }
    // The snapshot's command slot is the agent's title command: what it prints becomes the pane's title.
    if (adapter.snapshot?.event === event && typeof payload.conversation_title === 'string') reply.paneTitle = payload.conversation_title.split('\n')[0].trim();
    let meta = metaForEvent(adapter, event, payload);
    const lateId = lateBindingId(agentId, event, payload);
    if (Object.keys(meta).length === 0) return {};
    const tmux = new Tmux({ bin: env.BERTH_TMUX || 'tmux', socketPath });
    const session = tmux.sessionOfPane(pane);
    if (!session) return {};
    const ctx = createContext({ ...env, BERTH_TMUX_SOCKET_PATH: socketPath });
    const recorded = withLock(ctx.config.stateDir, () => {
      let live = tmux.listSessions().find((s) => s.name === session);
      const table = processes();
      const producers = sessionProducers(ctx, session, table);
      const ancestors: number[] = [];
      for (let pid = process.pid; pid > 1 && ancestors.length < 64 && !ancestors.includes(pid);) {
        ancestors.push(pid);
        pid = table.find((p) => p.pid === pid)?.ppid ?? 0;
      }
      if (!live?.meta.agent || live.meta.agent === 'shell') {
        const producer = producers[0];
        if (!ctx.config.autoAdopt || (!adapter.events.start.includes(event) && !lateId) || producers.length !== 1
          || producer.agent !== agentId || producer.pane !== pane || hookOwner(ancestors, table) !== producer.pid) return {};
        discover(ctx);
        live = tmux.listSessions().find((s) => s.name === session);
      }
      if (!live?.meta.agent) return {};
      if (meta[SUBAGENTS_IDLE]) {
        if (!live.meta.awaitingSubagents) return {};
        meta = { state: 'done', note: '', awaitingSubagents: '' };
      }
      if (meta[SNAPSHOT]) {
        // Snapshots repeat, so only a change is recorded. None changes done: one sent just before Stop can arrive after it.
        const current = live.meta.state ?? '';
        if (meta.state === current || current === 'done') return {};
        meta = { state: meta.state, note: '' };
      }
      if (live.meta.agent !== agentId) {
        tmux.setMeta(session, { bindingIssue: 'Agent producer changed. Verify the agent session before restoring.' });
        snapshotQuietly(ctx);
        return {};
      }
      const otherPane = live.meta.producerPane && live.meta.producerPane !== pane;
      if (producers.length > 1 || otherPane) {
        tmux.setMeta(session, { bindingIssue: 'Multiple independent agents. Move each agent to its own tmux session before restoring.' });
        snapshotQuietly(ctx);
        return {};
      }
      const producer = producers[0];
      if (producer) {
        if (producer.agent !== agentId || producer.pane !== pane || hookOwner(ancestors, table) !== producer.pid) return {};
      }
      if (!producer && (!live.meta.recovery || live.meta.recovery === 'confirmed') && meta.agentSessionId && live.meta.agentSessionId && meta.agentSessionId !== live.meta.agentSessionId) {
        tmux.setMeta(session, { bindingIssue: 'Cannot verify the producer of a different agent session. Inspect the agent and re-adopt before restoring.' });
        snapshotQuietly(ctx);
        return {};
      }
      const payloadId = payloadSessionId(payload);
      if (!adapter.events.start.includes(event) && typeof payloadId === 'string' && live.meta.agentSessionId && payloadId !== live.meta.agentSessionId) return {};
      if (producer && lateId && !live.meta.agentSessionId && (!live.meta.recovery || live.meta.recovery === 'confirmed')
        && (!live.meta.bindingIssue || [PRODUCER_CHANGED, BINDING_UNVERIFIED].includes(live.meta.bindingIssue))) {
        const existingProfile = readProfile(agentId, live.meta.profile);
        const observedProfile = captureProfile(agentId, env);
        if (live.meta.profile && (!existingProfile || profileKey(agentId, existingProfile) !== profileKey(agentId, observedProfile))) return {};
        meta = { ...meta, agentSessionId: lateId };
      }
      // Claim once in tmux, so simultaneous first hooks cannot both own the row.
      tmux.run(['set-option', '-o', '-t', `=${session}:`, '@berth_producerPane', pane], true);
      const owner = tmux.run(['display-message', '-p', '-t', `=${session}:`, '#{@berth_producerPane}'], true).stdout.trim();
      if (owner !== pane) {
        tmux.setMeta(session, { bindingIssue: 'Another pane owns this agent session. Separate agents before restoring.' });
        snapshotQuietly(ctx);
        return {};
      }
      const confirmsExisting = !!producer && typeof payloadId === 'string' && !!live.meta.agentSessionId && payloadId === live.meta.agentSessionId;
      const unconfirmed = !!live.meta.recovery && live.meta.recovery !== 'confirmed';
      // Any event carrying the expected ID confirms: a start hook can be lost (spec §5.4).
      const confirms = unconfirmed && (!!meta.agentSessionId || (typeof payloadId === 'string' && payloadId === live.meta.agentSessionId));
      const profile = meta.agentSessionId || confirms || (confirmsExisting && !live.meta.profile) ? captureProfile(agentId, env) : undefined;
      if (confirms) {
        const expectedProfile = readProfile(agentId, live.meta.profile);
        if (profile && expectedProfile && profileKey(agentId, profile) !== profileKey(agentId, expectedProfile)) {
          tmux.setMeta(session, { recovery: 'failed', recoveryDetail: 'Agent opened a different profile. The expected agent session and profile were preserved.' });
          snapshotQuietly(ctx);
          return {};
        }
        if (meta.agentSessionId && meta.agentSessionId !== live.meta.agentSessionId) {
          tmux.setMeta(session, { recovery: 'failed', recoveryDetail: 'Agent opened a different agent session. Inspect the terminal; the expected ID was preserved.' });
          snapshotQuietly(ctx);
          return {};
        }
        const dead = tmux.run(['display-message', '-p', '-t', pane, '#{pane_dead}'], true).stdout.trim();
        if (dead === '1') return {};
        tmux.setMeta(session, { recovery: 'confirmed', recoveryDetail: '' });
        tmux.keepFailedPane(session);
      }
      tmux.setMeta(session, {
        ...meta, producerPane: pane,
        ...(meta.state !== undefined ? { activityTiming: hookActivityTiming(
          meta.agentSessionId && meta.agentSessionId !== live.meta.agentSessionId ? undefined : live.meta.activityTiming,
          live.meta.state || '', meta.state, meta.topic !== undefined,
        ) } : meta.agentSessionId && meta.agentSessionId !== live.meta.agentSessionId ? { activityTiming: '' } : {}),
        ...(agentId === 'copilot' && event === 'userPromptSubmitted' ? {
          nativeTranscript: producer ? copilotCursor(meta.agentSessionId || live.meta.agentSessionId || '', env) : '',
        } : agentId === 'copilot' && adapter.events.start.includes(event) ? { nativeTranscript: '' } : {}),
        ...(producer ? { producerLifetime: processLifetime(producer.pid)?.key } : {}),
        ...(producer && (meta.agentSessionId || (typeof payloadId === 'string' && payloadId === live.meta.agentSessionId)) && (live.meta.bindingIssue === PRODUCER_CHANGED || live.meta.bindingIssue === BINDING_UNVERIFIED) ? { bindingIssue: '' } : {}),
        ...(profile ? { profile: JSON.stringify(profile) } : {}),
        // Every managed session has an identity, whatever the release switch says (spec §4.4).
        ...(live.meta.sid ? {} : { sid: randomUUID() }),
      });
      if (meta.state !== undefined) presentState(tmux, session, meta.state, { note: meta.note });
      // Hook naming (spec §4.2.1): a pending rename rides on the next hook that accepts a title.
      let current = session;
      let renamePending = !!live.meta.nameSync;
      const titled = adapter.naming?.hook?.events.includes(event);
      const title = typeof payload.session_title === 'string' ? payload.session_title : '';
      // A title set in the agent since the rename was made is the later naming, and holds.
      const superseded = !!title && title !== session && title !== live.meta.nameSync;
      if (live.meta.nameSync && titled && !superseded
        && (event !== 'SessionStart' || TITLE_SOURCES.includes(String(payload.source ?? 'startup')))) {
        if (title !== session) reply.sessionTitle = session;
        tmux.setMeta(session, { nameSync: '' });
        renamePending = false;
      } else if (titled && adapter.naming?.hook?.follows && (!live.meta.nameSync || superseded)) {
        renamePending = false;
        // The session name follows the title a person set (spec §4.2.1).
        const rebound = !!meta.agentSessionId && !!live.meta.agentSessionId && meta.agentSessionId !== live.meta.agentSessionId;
        if (superseded) tmux.setMeta(session, { nameSync: '' });
        if (title || rebound) current = followTitle(ctx, session, title, live.meta.cwd ?? String(payload.cwd ?? ''));
      }
      // The terminal title shows the label the core last wrote (spec §4.4).
      if (ctx.config.unifiedNames && (titled || adapter.events.done.includes(event))) {
        const cwd = live.meta.cwd ?? String(payload.cwd ?? '');
        const agentSessionId = meta.agentSessionId || live.meta.agentSessionId || '';
        const cache = join(ctx.config.stateDir, 'title-cache');
        const shown = rowLabel(true, { name: current, agent: agentId, cwd, agentSessionId, renamePending, agentSessionName: title || agentSessionName(agentId, cwd, agentSessionId, env, cache) }, env, cache).label;
        const label = shown === current ? '' : shown;
        if ((live.meta.label ?? '') !== label) {
          tmux.setMeta(current, { label });
          tmux.setTitle(current);
        }
      }
      // A new agent session id must reach the snapshot before any reboot.
      if (meta.agentSessionId || !live.meta.sid || (confirmsExisting && (profile || live.meta.bindingIssue === PRODUCER_CHANGED || live.meta.bindingIssue === BINDING_UNVERIFIED))) {
        snapshotQuietly(ctx);
      }
      return meta;
    });
    // Protocol naming retries a pending rename once the agent is active again.
    if (adapter.naming?.protocol) void nameAgentSession(ctx, session).catch(() => false);
    return recorded;
  } catch {
    return {};
  }
}
