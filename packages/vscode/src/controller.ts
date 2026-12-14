/** Session actions for Berth for VS Code; talks to the editor only through `Host`. */
import { spawnSync } from 'node:child_process';
import {
  adopt,
  adoptLaunched,
  forget,
  clearBell,
  create,
  ensure,
  list,
  presentCurrentState,
  stamp,
  rename,
  StateBusyError,
  sendAgentLine,
  end,
  detachTerminalClients,
  sessionForTerminal,
  inventory,
  retryRecovery,
  relocateRecovery,
  setRecoveryProfile,
  setRecoveryOptions,
  type Context,
  type SessionRow,
} from '@berthdev/berth';
import { basename } from 'node:path';
import { compareSessionNames, buildTree, nextAttention, relativeToWorkspace, renderLauncher, transitions, type Transition, type TreeView } from './model.js';

export type TerminalRole = 'main' | 'side';

export interface SessionLaunch {
  session: string;
  argv: string[];
  cwd: string;
  agent: string;
  startedAt: number;
  custom: boolean;
}

export interface Host {
  /** Folder groups in the order the user placed them in this workspace. */
  groupOrder?(): readonly string[];
  /**
   * Open a terminal running `argv` (an attach command). `main` is the one
   * most recently selected session terminal; `side` terminals are extra
   * views opened on request. Terminals are unnamed, so tab titles follow tmux.
   */
  openTerminal(session: string, argv: string[], role: TerminalRole, cwd?: string, options?: { newlyCreated: boolean }): void | Promise<void>;
  /** Process id of the main session terminal, when one is open. */
  mainTerminalPid(): Promise<number | undefined>;
  /** Focus a live Editor attachment and hand off unowned local clients. */
  focusExisting(session: string): Promise<boolean>;
  /** Sessions shown by a terminal in this window. */
  sessionsHere(): Set<string>;
  terminalPids?(): ReadonlySet<number>;
  terminalPidsReady?(): boolean;
  activeTerminalPid?(): number | undefined;
  renameSession?(from: string, to: string): void;
  /** Pinned sessions, saved per workspace (spec §6). */
  pinned?(): ReadonlySet<string>;
  savePinned?(names: readonly string[]): void;
  /** Pending reminders: session name to due time in ms, saved per workspace. */
  reminders?(): ReadonlyMap<string, number>;
  saveReminders?(entries: ReadonlyMap<string, number>): void;
  notify(transition: Transition): void;
  /** Called after a session is brought forward, e.g. to follow it in the explorer. */
  sessionShown?(row: SessionRow): void;
  /** This window's workspace folders. */
  workspaceFolders?(): string[];
  ownerWorkspace?(): string | undefined;
  formerWorkspaces?(): readonly string[];
  claimStartup?(): boolean;
}

/** How long after starting a custom launcher its session is expected. */
const LAUNCH_WINDOW_MS = 120_000;
const LOCK_WAIT_MS = 3_000;
/** Startup restore retries a busy state for about half a minute before reporting it. */
const STARTUP_ATTEMPTS = 5;

export class Controller {
  private rows: SessionRow[] = [];
  private mainAction: Promise<unknown> = Promise.resolve();
  private orderMain<T>(action: () => Promise<T> | T): Promise<T> {
    const result = this.mainAction.then(action, action);
    this.mainAction = result.catch(() => undefined);
    return result;
  }
  /**
   * Agent chosen for a custom launcher whose session is not known yet, and when
   * it started; `agent` is '' when the launcher picks the agent itself.
   */
  private pendingLaunch?: { agent: string; startedAt: number; terminalPid: number };
  readonly unread = new Set<string>();
  /** Current git branch per folder, for group headers. */
  private branches = new Map<string, string>();

  constructor(
    private readonly ctx: Context,
    private readonly host: Host,
    private readonly createSession: (options: Parameters<typeof create>[1]) => Promise<string> = async options => create(ctx, options),
    private readonly renameSession: (from: string, to: string) => Promise<void> = async (from, to) => rename(ctx, from, to),
  ) {}

  refresh(): { tree: TreeView; transitions: Transition[] } {
    return this.acceptInventory(inventory(this.ctx));
  }

  acceptInventory(next: SessionRow[], branches?: ReadonlyMap<string, string>): { tree: TreeView; transitions: Transition[] } {
    if (branches) this.branches = new Map(branches);
    this.followRenames(next);
    const changed = transitions(this.rows, next);
    this.rows = next;
    const listed = new Set(next.map((row) => row.name));
    const reminders = this.host.reminders?.() ?? new Map<string, number>();
    // An empty inventory, such as before tmux starts, is no evidence a session is gone.
    if (next.length && [...reminders.keys()].some((name) => !listed.has(name))) {
      this.host.saveReminders?.(new Map([...reminders].filter(([name]) => listed.has(name))));
    }
    for (const t of changed) {
      this.unread.add(t.name);
      this.host.notify(t);
    }
    return { tree: this.tree(), transitions: changed };
  }

  /** Membership is authoritative; sampled activity waits for full inspection. */
  acceptKnownSessions(next: SessionRow[]): TreeView {
    this.followRenames(next);
    const previous = new Map(this.rows.map(row => [row.name, row]));
    this.rows = next.map(row => {
      const prior = previous.get(row.name);
      if (!row.live || !prior?.live || row.agent !== prior.agent || row.agentSessionId !== prior.agentSessionId) return row;
      return { ...row, state: prior.state, note: prior.note, topic: prior.topic, activityTiming: prior.activityTiming };
    });
    // Full asynchronous inventory supplies branches; never probe Git on this path.
    for (const row of next) if (!this.branches.has(row.cwd)) this.branches.set(row.cwd, '');
    return this.tree();
  }

  tree(): TreeView {
    return buildTree(this.rows, {
      here: this.host.sessionsHere(),
      terminalPids: this.host.terminalPids?.(),
      terminalPidsReady: this.host.terminalPidsReady?.(),
      activeTerminalPid: this.host.activeTerminalPid?.(),
      unread: this.unread,
      branch: (cwd) => this.branch(cwd),
      workspaceFolders: this.host.workspaceFolders?.() ?? [],
      home: process.env.HOME ?? '',
      groupOrder: this.host.groupOrder?.() ?? [],
      pinned: this.host.pinned?.() ?? new Set(),
      reminders: this.host.reminders?.() ?? new Map(),
    });
  }

  row(name: string): SessionRow | undefined {
    return this.rows.find((r) => r.name === name) ?? list(this.ctx).find((r) => r.name === name);
  }

  private branch(cwd: string): string {
    if (!this.branches.has(cwd)) {
      const r = spawnSync('git', ['-C', cwd, 'branch', '--show-current'], { encoding: 'utf8', timeout: 2000, killSignal: 'SIGKILL' });
      this.branches.set(cwd, r.status === 0 ? r.stdout.trim() : '');
    }
    return this.branches.get(cwd) ?? '';
  }

  /**
   * Startup (spec §6): rebuild missing vscode sessions, then show the first
   * one not attached anywhere in the main terminal. Others stay listed.
   */
  async startup(): Promise<string | undefined> {
    if (this.host.terminalPidsReady?.() === false) return undefined;
    const ownerWorkspace = this.host.ownerWorkspace?.();
    if (!ownerWorkspace || !this.host.claimStartup?.()) return undefined;
    // Background work: a busy state (terminals reattaching after a reload) waits and retries.
    // A workspace keeps the sessions stamped with a key it had before (spec §6).
    const former = this.host.formerWorkspaces?.() ?? [];
    for (let attempt = 1; ; attempt++) {
      try {
        for (const key of [ownerWorkspace, ...former]) ensure(this.ctx, { origin: 'vscode', ownerWorkspace: key, lockTimeoutMs: LOCK_WAIT_MS });
        for (const row of former.length ? list(this.ctx) : []) {
          if (row.live && row.managed && row.origin === 'vscode' && former.includes(row.ownerWorkspace ?? '')) stamp(this.ctx, row.name, { ownerWorkspace });
        }
        break;
      } catch (error) {
        if (!(error instanceof StateBusyError) || attempt >= STARTUP_ATTEMPTS) throw error;
        await new Promise<void>((resolve) => setTimeout(resolve, LOCK_WAIT_MS));
      }
    }
    if (this.host.sessionsHere().size > 0) return undefined;
    const first = list(this.ctx)
      .filter((r) => r.live && r.managed && !r.bindingIssue && r.origin === 'vscode' && r.ownerWorkspace === ownerWorkspace && r.attachedClients === 0)
      .sort((a, b) => compareSessionNames(a.name, b.name))[0];
    if (!first) return undefined;
    await this.show(first.name);
    return first.name;
  }

  /**
   * The session the main terminal's tmux client is on, e.g. after a custom
   * launcher attached it or the user switched sessions inside tmux.
   */
  async mainSession(): Promise<string | undefined> {
    return (await this.mainAttachment())?.session;
  }

  async mainAttachment(): Promise<{ session: string; terminalPid: number } | undefined> {
    const pid = await this.host.mainTerminalPid();
    if (!pid) return undefined;
    const session = sessionForTerminal(this.ctx.tmux, pid);
    return session ? { session, terminalPid: pid } : undefined;
  }

  /**
   * Called when the main terminal's session is known. A session a custom
   * launcher created without Berth metadata is adopted with the chosen agent
   * (or, when the launcher picked it, the agent running in the pane) and its
   * detected directory; one the launcher stamped is left as it is.
   */
  async settleLaunch(session: string, observedTerminalPid: number): Promise<boolean> {
    const intent = this.pendingLaunch;
    if (!intent || observedTerminalPid !== intent.terminalPid) return false;
    const terminalPid = await this.host.mainTerminalPid();
    if (this.pendingLaunch !== intent || terminalPid !== intent.terminalPid) return false;
    // A launcher that failed leaves nothing to settle; don't adopt later picks.
    if (Date.now() - intent.startedAt > LAUNCH_WINDOW_MS) {
      this.pendingLaunch = undefined;
      return false;
    }
    const settlement = adoptLaunched(this.ctx, session, { agent: intent.agent, startedAt: intent.startedAt, origin: 'vscode' });
    if (settlement === 'predates-launch') return false;
    this.pendingLaunch = undefined;
    return settlement === 'settled';
  }

  /** Selection preserves every other session's terminal attachment. */
  show(name: string): Promise<void> {
    return this.orderMain(() => this.showNow(name));
  }

  private async showNow(name: string): Promise<void> {
    this.pendingLaunch = undefined;
    this.ensureAvailable(name);
    if (!await this.host.focusExisting(name)) {
      if (this.host.terminalPidsReady?.() === false &&
        this.ctx.tmux.listSessions().some(row => row.name === name && row.attachedClients > 0)) {
        throw new Error('Terminal identification is still in progress. Try opening the session again.');
      }
      await this.host.openTerminal(name, this.ctx.tmux.attachArgv(name), 'main');
    }
    this.attached(name);
    const row = this.row(name);
    if (row) this.host.sessionShown?.(row);
    presentCurrentState(this.ctx, name);
  }

  /** Show the next session waiting for the user, or unread; returns it. */
  async showNextAttention(current?: string): Promise<string | undefined> {
    this.rows = list(this.ctx);
    const next = nextAttention(this.rows, this.unread, current);
    if (next) await this.show(next);
    return next;
  }

  /** An extra terminal beside the main one, for watching two sessions at once. */
  async openToSide(name: string): Promise<void> {
    this.ensureAvailable(name);
    await this.host.openTerminal(name, this.ctx.tmux.attachArgv(name), 'side');
    this.attached(name);
    presentCurrentState(this.ctx, name);
  }

  private ensureAvailable(name: string): void {
    if (this.ctx.tmux.hasSession(name)) return;
    const result = ensure(this.ctx, { session: name, lockTimeoutMs: LOCK_WAIT_MS })[0];
    if (!this.ctx.tmux.hasSession(name)) throw new Error(`${this.row(name)?.label ?? name}: ${result?.detail ?? result?.outcome ?? 'Session no longer exists. Refresh the list.'}`);
  }

  private attached(name: string): void {
    // Managed means the live session records an agent; the full listing is not needed to know it.
    if (this.ctx.tmux.listSessions().find((row) => row.name === name)?.meta.agent) {
      stamp(this.ctx, name, { origin: 'vscode', ownerWorkspace: this.host.ownerWorkspace?.() ?? '' });
      clearBell(this.ctx, name);
      this.ctx.tmux.setTitle(name);
    }
    this.unread.delete(name);
  }

  setRecoveryOptions(name: string, options: readonly string[]): void {
    setRecoveryOptions(this.ctx, name, options);
  }

  setRecoveryProfile(name: string, root: string): void {
    setRecoveryProfile(this.ctx, name, root);
  }

  relocateRecovery(name: string, cwd: string): void {
    relocateRecovery(this.ctx, name, cwd);
  }

  async retryRecovery(name: string): Promise<void> {
    const result = retryRecovery(this.ctx, name);
    if (result.outcome !== 'resume-requested' && result.outcome !== 'launched') throw new Error(result.detail ?? result.outcome);
    await this.show(name);
  }

  detach(name: string): Promise<void> {
    return this.orderMain(() => {
      this.pendingLaunch = undefined;
      detachTerminalClients(this.ctx.tmux, name, this.host.terminalPids?.() ?? new Set());
    });
  }

  /**
   * Start a session. A custom launcher starts agents (spec §6); a plain shell
   * is always Berth's own. `agent` is undefined when the launcher picks it.
   */
  async prepareNewSession(agent: string | undefined, cwd: string, customLauncher = '', workspaceFolders: string[] = []): Promise<SessionLaunch> {
    this.pendingLaunch = undefined;
    const startedAt = Date.now();
    if (customLauncher && agent !== 'shell') {
      const command = renderLauncher(customLauncher, { agent: agent ?? '', cwd, relative: relativeToWorkspace(cwd, workspaceFolders), name: basename(cwd) });
      return { session: '', argv: [process.env.SHELL || '/bin/sh', '-lc', command], cwd, agent: agent ?? '', startedAt, custom: true };
    }
    const session = await this.createSession({ agent: agent ?? 'shell', cwd, origin: 'vscode', ownerWorkspace: this.host.ownerWorkspace?.() });
    return { session, argv: this.ctx.tmux.attachArgv(session), cwd, agent: agent ?? 'shell', startedAt, custom: false };
  }

  /** Called only after the host has acknowledged this launch's terminal. */
  completeNewSession(plan: SessionLaunch, terminalPid?: number): void {
    if (plan.custom) {
      if (terminalPid) this.pendingLaunch = { agent: plan.agent, startedAt: plan.startedAt, terminalPid };
      return;
    }
    clearBell(this.ctx, plan.session);
    presentCurrentState(this.ctx, plan.session);
    let row = list(this.ctx).find(row => row.name === plan.session);
    if (row?.managed && (row.origin !== 'vscode' || (row.ownerWorkspace ?? '') !== (this.host.ownerWorkspace?.() ?? ''))) {
      this.attached(plan.session);
      row = list(this.ctx).find(row => row.name === plan.session);
    }
    this.unread.delete(plan.session);
    if (row) {
      this.rows = [...this.rows.filter(existing => existing.name !== row.name), row];
      this.host.sessionShown?.(row);
    }
  }

  /**
   * New session in `cwd`. With a custom launcher (spec §5.2) the launcher runs
   * in the session terminal and creates, stamps and attaches the session
   * itself; Berth learns which session it is from the terminal's tmux client.
   */
  async newSession(agent: string | undefined, cwd: string, customLauncher = '', workspaceFolders: string[] = []): Promise<string | undefined> {
    return this.orderMain(async () => {
      const plan = await this.prepareNewSession(agent, cwd, customLauncher, workspaceFolders);
      await this.host.openTerminal(plan.session, plan.argv, 'main', cwd, { newlyCreated: !plan.custom });
      this.completeNewSession(plan, await this.host.mainTerminalPid());
      return plan.session || undefined;
    });
  }

  /** Agents running in live sessions, for setup that matters now. */
  liveAgents(): string[] {
    return [...new Set(this.rows.filter(row => row.live && row.agent && row.agent !== 'shell').map(row => row.agent))];
  }

  async rename(from: string, to: string): Promise<void> {
    await this.renameSession(from, to);
    this.moved(from, to);
  }

  /** A session the core renamed to follow its agent session name keeps what this window holds by name (spec §4.2.1). */
  private followRenames(next: readonly SessionRow[]): void {
    const names = new Set(next.map((row) => row.name));
    for (const prior of this.rows) {
      if (!prior.id || names.has(prior.name)) continue;
      const now = next.find((row) => row.id === prior.id);
      if (now) this.moved(prior.name, now.name);
    }
  }

  private moved(from: string, to: string): void {
    this.host.renameSession?.(from, to);
    if (this.unread.delete(from)) this.unread.add(to);
    const reminder = this.host.reminders?.().get(from);
    if (reminder !== undefined) this.host.saveReminders?.(new Map([...this.host.reminders!()].map(([name, at]) => [name === from ? to : name, at])));
    if (this.host.pinned?.().has(from)) this.savePins([...this.host.pinned!()].map((name) => name === from ? to : name));
    this.rows = this.rows.map((row) => row.name === from ? { ...row, name: to } : row);
  }

  /** Confirmed by the user; the core picks the agent pane and refuses while busy. */
  sendAgentLine(name: string, agent: string, line: string): void {
    sendAgentLine(this.ctx, name, agent, line);
  }

  kill(name: string): void {
    end(this.ctx, name);
  }

  /** The user has seen it without opening it. */
  markRead(name: string): void {
    this.unread.delete(name);
  }

  /** Back into attention navigation, to come back to later. */
  markUnread(name: string): void {
    this.unread.add(name);
  }

  /** While the release switch exists a pin is kept under the name and the session ID, so either setting finds it (spec §4.4). */
  private pinKeys(name: string): string[] {
    return [name, this.row(name)?.stateKey ?? name];
  }

  pin(name: string): void {
    this.savePins([...(this.host.pinned?.() ?? []), ...this.pinKeys(name)]);
  }

  unpin(name: string): void {
    const keys = this.pinKeys(name);
    this.savePins([...(this.host.pinned?.() ?? [])].filter((pinned) => !keys.includes(pinned)));
  }

  /** Bring a session back to attention at `at` (ms). */
  remind(name: string, at: number): void {
    this.host.saveReminders?.(new Map([...(this.host.reminders?.() ?? []), [name, at]]));
  }

  cancelReminder(name: string): void {
    this.host.saveReminders?.(new Map([...(this.host.reminders?.() ?? [])].filter(([session]) => session !== name)));
  }

  /** Due reminders mark their session unread and notify once. */
  fireDueReminders(now = Date.now()): string[] {
    const reminders = [...(this.host.reminders?.() ?? [])];
    const due = reminders.filter(([, at]) => at <= now).map(([name]) => name);
    if (!due.length) return [];
    this.host.saveReminders?.(new Map(reminders.filter(([name]) => !due.includes(name))));
    for (const name of due) {
      this.unread.add(name);
      this.host.notify({ name, label: this.row(name)?.label, state: 'reminder', note: '' });
    }
    return due;
  }

  private savePins(names: string[]): void {
    this.host.savePinned?.([...new Set(names)]);
  }

  /** Stop restoring a stopped session. */
  forget(name: string): void {
    forget(this.ctx, name);
  }

  adopt(name: string, agent: string): void {
    adopt(this.ctx, name, agent, 'vscode');
  }
}
