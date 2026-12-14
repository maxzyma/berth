/** Pure view logic for Berth for VS Code (spec §6); no `vscode` import, so it is unit-testable. */
import { basename } from 'node:path';
import { getAdapter, profileRoot, sessionNameIssue, shellQuote, suggestSessionName, type SessionRow } from '@berthdev/berth';
import { activityTimeLines } from './activityTime.js';
import { WORKING_ICON } from './view/iconSemantics.js';
import { applyGroupOrder } from './groupOrder.js';

export type Connection = 'attached-here' | 'attached-unknown' | 'attached-elsewhere' | 'detached' | 'stopped';

/** One line of a hover card, led by a codicon (spec §6). */
export interface HoverLine {
  icon: string;
  hostApplication?: string;
  currentWindow?: boolean;
  text: string;
  kind?: 'title' | 'quote' | 'rule' | 'path' | 'warning';
  /** Secondary text on a title line (the agent's name). */
  sub?: string;
  /** A state chip on a title line; tone colours it like the card. */
  chip?: { icon: string; text: string; tone: Attention | 'muted' };
  /** Full text when `text` is shortened (paths). */
  full?: string;
  copyValue?: string;
  copyLabel?: string;
  checkRecoveryFor?: string;
  /** A repair this line offers, run for that session. */
  recoveryAction?: { session: string; action: string };
}

/**
 * A session card (spec §6): the agent's icon, the name and a state badge on
 * line one with compact connection markers; the subtitle on line two; the
 * rest in the hover card.
 */
export interface RowView {
  name: string;
  label: string;
  /** The label is a title the agent generated; shown as secondary text (spec §4.4). */
  generated?: boolean;
  /** Agent id, for the card's icon; '' for an unmanaged session. */
  agent: string;
  /** Line two: what a waiting or finished agent said, else the topic. */
  subtitle: string;
  subtitleKind: 'note' | 'topic' | '';
  /** Full connection label for accessibility. */
  details: string;
  location: { icon: string; additional: number; hostApplication?: string; currentWindow: boolean };
  hover: HoverLine[];
  /** Matched by the context menu's when clauses (`berthItem`). */
  contextValue: string;
  icon: 'working' | 'waiting' | 'done' | 'stopped' | 'idle' | 'unmanaged';
  /** One character beside the name: the state, else unread. */
  badge: string;
  /** Colour goes only to what needs the user; everything else stays grey. */
  attention: Attention;
  unread: boolean;
  /** Listed in the Pinned section instead of its folder (spec §6). */
  pinned?: boolean;
  /** A pinned row's folder name, shown beside its name (spec §6). */
  folder?: string;
  /** When a pending reminder falls due, ISO time (spec §6). */
  reminder?: string;
  /** Installed hooks this live session no longer reports through (spec §4.2). */
  hooksSilent?: boolean;
  /** Other live Berth sessions bound to the same agent session (spec §4.2). */
  sharedWith?: string[];
  active?: boolean;
}

/** Where a folder sits relative to this window's workspace (spec §6). */
export type Place = 'workspace' | 'root' | 'inside' | 'outside';

/** Which workspace folder a group belongs to, drawn as a letter tile (spec §6). */
export interface Family { letters: string; colour: number; root: boolean; name: string }

/** What needs the user: someone waiting outranks something unread (spec §6). */
export type Attention = 'waiting' | 'unread' | '';

export interface GroupView {
  cwd: string;
  label: string;
  place: Place;
  /** Present only while the window has several workspace folders. */
  family?: Family;
  branch?: string;
  /** The most urgent of its sessions, shown on the group row when collapsed. */
  attention: Attention;
  hover: HoverLine[];
  rows: RowView[];
}

export const PLACE_CODICON: Record<Place, string> = { workspace: 'home', root: 'root-folder', inside: 'file-directory', outside: 'folder-library' };

export const PLACE_TEXT: Record<Place, string> = {
  workspace: "This window's workspace folder",
  root: "Another folder in this window's workspace",
  inside: "Inside this window's workspace",
  outside: "Outside this window's workspace",
};

const norm = (p: string) => p.replace(/\/+$/, '');

/** The first workspace folder is the one the window was opened on (spec §6). */
export function placeOf(cwd: string, workspaceFolders: readonly string[]): Place {
  const target = norm(cwd);
  const at = workspaceFolders.findIndex((f) => norm(f) === target);
  if (at >= 0) return at === 0 ? 'workspace' : 'root';
  return workspaceFolders.some((f) => target.startsWith(`${norm(f)}/`)) ? 'inside' : 'outside';
}

/** Index of the workspace folder a folder is, or lies most closely inside; -1 outside them all. */
export function familyOf(cwd: string, workspaceFolders: readonly string[]): number {
  const target = norm(cwd);
  let best = -1;
  workspaceFolders.forEach((f, i) => {
    const base = norm(f);
    if ((target === base || target.startsWith(`${base}/`)) && (best < 0 || base.length > norm(workspaceFolders[best]).length)) best = i;
  });
  return best;
}

const FAMILY_COLOURS = 6;

/** A letter tile per workspace folder: letters differ even where colours repeat (spec §6). */
export function familyMarks(workspaceFolders: readonly string[]): { letters: string; colour: number }[] {
  const names = workspaceFolders.map((f) => Array.from(folderLabel(f)));
  const show = (chars: string[]) => chars.map((c, i) => (i ? c.toLowerCase() : c.toUpperCase())).join('');
  const schemes: ((name: string[], index: number) => string)[] = [
    (n) => show(n.slice(0, 1)), (n) => show(n.slice(0, 2)), (n) => show([n[0], n[n.length - 1]]), (n, i) => `${show(n.slice(0, 1))}${i + 1}`];
  let letters = names.map((n, i) => schemes[0](n, i));
  for (const scheme of schemes.slice(1)) {
    const clash = letters.map((mark, i) => letters.some((other, j) => j !== i && other === mark));
    if (!clash.some(Boolean)) break;
    letters = letters.map((mark, i) => (clash[i] ? scheme(names[i], i) : mark));
  }
  const used = new Set<number>();
  return names.map((n, i) => {
    let colour = n.reduce((sum, c) => (sum * 31 + c.codePointAt(0)!) % 9973, 7) % FAMILY_COLOURS;
    for (let k = 0; k < FAMILY_COLOURS && used.has(colour); k++) colour = (colour + 1) % FAMILY_COLOURS;
    used.add(colour);
    return { letters: letters[i], colour };
  });
}

/**
 * Milliseconds before a hover card opens: Berth's own setting when it holds a
 * valid value, else VS Code's `workbench.hover.delay` (spec §6).
 */
export function hoverDelay(own: unknown, workbench: unknown): number {
  const valid = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value) && value >= 0;
  return valid(own) ? own : valid(workbench) ? workbench : 500;
}

/** A folder group's name: the folder's own name, or the whole path for `/`. */
export function folderLabel(cwd: string): string {
  return basename(cwd) || cwd;
}

/** A folder with what the default order needs. */
export function placed(cwd: string, workspaceFolders: readonly string[]): { cwd: string; place: Place; family: number } {
  return { cwd, place: placeOf(cwd, workspaceFolders), family: familyOf(cwd, workspaceFolders) };
}

/** Default folder order: each workspace folder with the folders inside it, then folders outside, by path (spec §6). */
export function compareFolders(a: { cwd: string; place: Place; family?: number }, b: { cwd: string; place: Place; family?: number }): number {
  const family = (f: typeof a) => (f.place === 'outside' ? Infinity : Math.max(f.family ?? 0, 0));
  const inside = (f: typeof a) => Number(f.place === 'inside');
  return (family(a) === family(b) ? 0 : family(a) - family(b)) || inside(a) - inside(b) || a.cwd.localeCompare(b.cwd);
}

/**
 * Agents for a new session: those named in `order` first, in that order,
 * then the rest in their usual order. Unknown ids are ignored.
 */
export function orderAgents<T extends { id: string }>(agents: readonly T[], order: readonly string[]): T[] {
  const rank = (id: string) => {
    const i = order.indexOf(id);
    return i < 0 ? order.length : i;
  };
  return agents.map((a, i) => ({ a, i })).sort((x, y) => rank(x.a.id) - rank(y.a.id) || x.i - y.i).map(({ a }) => a);
}

export interface TreeView {
  /** Pinned sessions, above the folders and out of their lists (spec §6). */
  pinned: RowView[];
  groups: GroupView[];
  unmanaged: RowView[];
  waiting: number;
}

export function connection(row: SessionRow, here: ReadonlySet<string>, terminalPids?: ReadonlySet<number>, pidsReady = true): Connection {
  if (!row.live) return 'stopped';
  const local = row.connections?.some((client) => client.ancestors.some((pid) => terminalPids?.has(pid)));
  if (local || (!terminalPids && here.has(row.name) && row.attachedClients > 0)) return 'attached-here';
  const connected = row.attachedClients > 0 || !!row.connections?.length;
  if (!connected) return 'detached';
  if (!pidsReady || !terminalPids || !row.connections?.length || row.connections.every(client => client.ancestors.length < 2)) return 'attached-unknown';
  return 'attached-elsewhere';
}

const CONNECTION_TEXT: Record<Connection, string> = {
  'attached-here': 'Shown in this window',
  'attached-elsewhere': 'Open in another terminal',
  'attached-unknown': 'Connected; its window has not yet been identified',
  detached: 'Not open in any terminal',
  stopped: 'Stopped; no running terminal',
};

const STATE_TEXT: Record<RowView['icon'], string> = {
  working: 'Working',
  waiting: 'Waiting for you',
  done: 'Finished, unread',
  idle: 'Idle',
  stopped: 'Stopped',
  unmanaged: '',
};

// A finished turn is only shown while unread; the renderer uses a circle check.
const BADGE: Partial<Record<RowView['icon'], string>> = { working: '⋯', waiting: '!', done: '•' };

/** One icon per tooltip line (spec §6). */
const CONNECTION_CODICON: Record<Connection, string> = {
  'attached-here': 'terminal',
  'attached-elsewhere': 'terminal',
  'attached-unknown': 'terminal',
  detached: 'debug-disconnect',
  stopped: 'debug-stop',
};

const STATE_CODICON: Record<RowView['icon'], string> = {
  working: WORKING_ICON,
  waiting: 'bell-dot',
  done: 'pass-filled',
  idle: 'circle-outline',
  stopped: 'debug-stop',
  unmanaged: 'terminal',
};

const CONNECTION_SHORT: Record<Connection, string> = {
  'attached-here': 'This window',
  'attached-elsewhere': 'Other terminal',
  'attached-unknown': 'Connected',
  detached: 'detached',
  stopped: 'stopped',
};

export interface ViewInput {
  here: ReadonlySet<string>;
  terminalPids?: ReadonlySet<number>;
  terminalPidsReady?: boolean;
  activeTerminalPid?: number;
  unread: ReadonlySet<string>;
  branch: (cwd: string) => string;
  workspaceFolders?: readonly string[];
  /** The user's home, to shorten paths as `~/…`. */
  home?: string;
  /** Folder groups in the order the user placed them, saved per workspace. */
  groupOrder?: readonly string[];
  /** Sessions the user pinned, saved per workspace. */
  pinned?: ReadonlySet<string>;
  /** Pending reminders: session name to due time in ms, saved per workspace. */
  reminders?: ReadonlyMap<string, number>;
  now?: number;
}

/** A folder as the user reads it: `<workspace>/rel` inside the workspace, `~/…` under home. */
export function shortPath(cwd: string, workspaceFolders: readonly string[], home = ''): string {
  const target = norm(cwd);
  for (const folder of [...workspaceFolders].sort((a, b) => b.length - a.length)) {
    const base = norm(folder);
    if (target === base || target.startsWith(`${base}/`)) return `${basename(base)}${target.slice(base.length)}`;
  }
  const h = norm(home);
  return h && (target === h || target.startsWith(`${h}/`)) ? `~${target.slice(h.length)}` : target;
}

const HOOKS_MISSING = "This agent's Berth hooks are not installed. State updates and future agent session binding may be unavailable. Right-click → Install Agent Hooks.";

/** Context-menu tokens for the repair actions a stopped session needs now (spec §6). */
function recoveryBlockers(row: SessionRow): string {
  if (row.live) return '';
  const agent = row.agent !== 'shell';
  return `${row.cwdMissing ? ' cwd-missing' : ''}${agent && !row.profile ? ' profile-unknown' : ''}${agent && row.recoveryOptionsRequired ? ' options-required' : ''}`;
}

export function rowView(row: SessionRow, input: ViewInput): RowView {
  const conn = connection(row, input.here, input.terminalPids, input.terminalPidsReady);
  const clients = row.live ? row.connections ?? [] : [];
  const locations = clients.map((client) => ({
    local: client.ancestors.some((pid) => input.terminalPids?.has(pid)),
    label: client.ancestors.some((pid) => input.terminalPids?.has(pid)) ? [client.application, 'This window'].filter(Boolean).join(' · ') : [client.application || 'Other terminal', client.workspace].filter(Boolean).join(' · '),
    terminal: client.terminal,
    application: client.application,
  })).sort((a, b) => Number(b.local) - Number(a.local));
  const count = row.live ? Math.max(row.attachedClients, clients.length) : 0;
  const location = locations[0]?.label ?? CONNECTION_SHORT[conn];
  const summary = `${location}${count > 1 ? ` +${count - 1}` : ''}`;
  const compactLocation = {
    icon: CONNECTION_CODICON[conn],
    hostApplication: locations[0]?.application,
    currentWindow: conn === 'attached-here',
    additional: Math.max(0, count - 1),
  };
  const connectionLines: HoverLine[] = locations.length
    ? locations.map((location) => ({ icon: 'terminal', hostApplication: location.application, currentWindow: location.local, text: `${location.label}${location.terminal ? ` · ${location.terminal}` : ''}` }))
    : [{ icon: CONNECTION_CODICON[conn], text: CONNECTION_TEXT[conn] }];
  if (conn === 'attached-unknown' && locations.length) connectionLines.push({ icon: 'info', text: CONNECTION_TEXT[conn] });
  if (locations.length && count > locations.length) connectionLines.push({ icon: 'terminal', text: `${count - locations.length} other terminal(s)` });
  const unread = input.unread.has(row.name);
  const active = !!input.activeTerminalPid && !!row.live
    && clients.some(client => client.ancestors.includes(input.activeTerminalPid!));
  if (!row.managed) {
    return {
      name: row.name,
      label: row.name,
      agent: '',
      active,
      subtitle: '',
      subtitleKind: '',
      details: summary,
      location: compactLocation,
      hover: [
        { icon: 'terminal', text: row.name, copyValue: row.name, copyLabel: 'session name', kind: 'title', sub: 'not an agent session' },
        { icon: row.bindingIssue ? 'warning' : 'info', text: row.bindingIssue || 'Adopt it to manage it', ...(row.bindingIssue ? { kind: 'warning' as const } : {}) },
        { icon: '', text: '', kind: 'rule' },
        ...connectionLines,
      ],
      contextValue: `session unmanaged live ${conn}`,
      icon: 'unmanaged',
      badge: '',
      attention: '',
      unread: false,
    };
  }
  const branch = input.branch(row.cwd);
  const hooksMissing = row.hooks === 'missing' || row.hooks === 'broken';
  // A finished turn matters until the user has seen it; after that it is idle (spec §6).
  const state = row.state === 'done' && !unread ? '' : row.state;
  const icon = !row.live ? 'stopped' : state === 'working' || state === 'waiting' || state === 'done' ? state : 'idle';
  const agentName = getAdapter(row.agent)?.displayName ?? row.agent;
  const note = (icon === 'waiting' || icon === 'done') && row.note ? row.note : '';
  // Idle says nothing; any other state is a chip on the title line.
  const chip = icon === 'idle' ? undefined : { icon: STATE_CODICON[icon], text: STATE_TEXT[icon], tone: icon === 'waiting' ? ('waiting' as const) : unread && icon !== 'working' ? ('unread' as const) : ('muted' as const) };
  const topic = row.topic !== row.name ? row.topic : '';
  // The core decides what the row is called (spec §4.4); the session name is then a detail.
  const label = row.label ?? row.name;
  const title = row.agentSessionName !== row.name && row.agentSessionName !== label ? row.agentSessionName : '';
  const preview = row.live && !note && !topic && !title && row.terminalPreview !== row.name ? row.terminalPreview : '';
  const supporting = note || topic || title || preview || '';
  const hover: HoverLine[] = [
    { icon: '', text: label, copyValue: label, copyLabel: label === row.name ? 'session name' : 'agent session name', kind: 'title', sub: agentName, chip },
    ...(note ? [{ icon: 'comment', text: note, copyValue: note, copyLabel: 'notification', kind: 'quote' as const }] : []),
    ...(topic && topic !== note ? [{ icon: 'comment-discussion', text: row.topic, copyValue: row.topic, copyLabel: 'task text' }] : []),
    ...(preview ? [{ icon: 'comment-discussion', text: `Visible terminal prompt: ${preview}`, copyValue: preview, copyLabel: 'terminal prompt' }] : []),
    ...activityTimeLines(row, input.now),
    { icon: '', text: '', kind: 'rule' },
    ...connectionLines,
    ...(title && title !== topic && title !== note ? [{ icon: 'comment-discussion', text: `Agent session: ${row.agentSessionName}`, copyValue: row.agentSessionName, copyLabel: 'agent session name' }] : []),
    ...(branch ? [{ icon: 'git-branch', text: branch, copyValue: branch, copyLabel: 'branch' }] : []),
    { icon: 'folder', text: shortPath(row.cwd, input.workspaceFolders ?? [], input.home), full: row.cwd, copyValue: row.cwd, copyLabel: 'folder path', kind: 'path' },
    ...(row.recoveryOptionsRequired ? [{ icon: 'warning', text: 'Review Recovery Options before resuming: saved launch options need verification or use unsupported syntax.' }] : []),
    ...(row.profile ? [{ icon: 'folder', text: `Agent profile: ${profileRoot(row.agent, row.profile)}`, copyValue: profileRoot(row.agent, row.profile), copyLabel: 'agent profile' }] : !row.live && row.agent !== 'shell' ? [{ icon: 'info', text: 'Choose Recovery Profile before resuming this agent session.' }] : []),
    ...(row.agentSessionId ? [{ icon: 'key', text: `Agent session ID: ${row.agentSessionId}`, copyValue: row.agentSessionId, copyLabel: 'agent session ID' }] : []),
    ...(row.recovery && row.recovery !== 'confirmed' ? [{ icon: 'warning', text: `Recovery ${row.recovery}: ${row.recoveryDetail ?? 'Inspect the terminal.'}`, kind: 'warning' as const }] : []),
    ...(!row.live && row.agent !== 'shell' ? [{ icon: 'history', text: `Recovery: ${row.bindingIssue ? 'binding needs verification' : row.agentSessionId ? 'agentSessionId recorded' : 'agentSessionId not bound'}`, checkRecoveryFor: row.name }] : []),
    ...(!row.live && row.bindingIssue ? [{ icon: 'warning', text: row.bindingIssue, kind: 'warning' as const }] : []),
    ...(hooksMissing
      ? [{ icon: 'warning', text: row.hooks === 'broken' ? 'Agent hooks are incomplete or their runtime files are unavailable. Reinstall hooks to repair state updates and agent session binding.' : HOOKS_MISSING, kind: 'warning' as const }]
      : []),
    ...(row.sharedWith?.length ? [{ icon: 'warning', kind: 'warning' as const, text: row.bindingIssue
      ?? `This agent session is also open in ${row.sharedWith.join(', ')}; this session keeps it for recovery. Two processes writing one agent session can lose messages: close one, or branch in one of them.` }] : []),
    ...(row.hooksSilent ? [{ icon: 'warning', text: "This session's hooks are not reporting: it is still using hook configuration it loaded earlier. Restart it, for example by exiting the agent and resuming the agent session, to load the current configuration.", kind: 'warning' as const }] : []),
    ...(row.hookSetup ? [{ icon: 'info', text: row.hookSetup }] : []),
    ...(!row.live && row.agent !== 'shell' && !row.agentSessionId
      ? [{ icon: 'info', text: 'Agent session not bound: automatic recovery is unavailable. Use the agent session picker or start a new session explicitly.' }]
      : []),
  ];
  return {
    name: row.name,
    label: row.label ?? row.name,
    ...(row.labelGenerated ? { generated: true } : {}),
    active,
    agent: row.agent,
    subtitle: supporting,
    subtitleKind: note ? 'note' : supporting ? 'topic' : '',
    details: summary,
    location: compactLocation,
    hover,
    contextValue: `session managed${row.agent !== 'shell' ? ' agent-session' : ''} ${row.live ? 'live' : 'stopped'} ${conn}${hooksMissing || row.hooks === 'unknown' ? ' hooks-missing' : ''}${unread ? ' unread' : ''}${row.recovery === 'failed' || row.recovery === 'unconfirmed' ? ' recovery-retry' : ''}${recoveryBlockers(row)}`,
    icon,
    badge: BADGE[icon] ?? (unread ? '•' : ''),
    attention: icon === 'waiting' ? 'waiting' : unread && icon !== 'working' ? 'unread' : '',
    unread,
    ...(row.hooksSilent ? { hooksSilent: true } : {}),
    ...(row.sharedWith?.length ? { sharedWith: row.sharedWith } : {}),
  };
}

const sessionNames = new Intl.Collator('en', { numeric: true });

/** Stable natural ordering, including a tie-break for names such as job-2/job-02. */
export function compareSessionNames(a: string, b: string): number {
  return sessionNames.compare(a, b) || (a < b ? -1 : a > b ? 1 : 0);
}

function time(value: string | undefined): number {
  const parsed = value ? Date.parse(value) : NaN;
  return Number.isFinite(parsed) ? parsed : 0;
}

/** When a session last sent or received a message, as Berth recorded it (spec §6, Order). */
function activityTime(row: SessionRow): number {
  if (!row.live) return 0;
  const timing = row.activityTiming;
  return Math.max(time(row.lastActivity), time(timing?.stateSince), time(timing?.turnStartedAt));
}

/** Most recently active first; sessions without a time, and ties, in natural name order (spec §6). */
export function compareRecent(a: SessionRow, b: SessionRow): number {
  return activityTime(b) - activityTime(a) || compareSessionNames(a.name, b.name);
}

/** A session's readiness findings written into its details, in place of the check button (spec §6). */
export function withReadiness(tree: TreeView, session: string, items: readonly { label: string; detail: string; action?: string }[]): TreeView {
  const found: HoverLine[] = items.map(item => ({ icon: item.action ? 'tools' : 'info', text: `${item.label}. ${item.detail}`,
    ...(item.action ? { recoveryAction: { session, action: item.action } } : {}) }));
  const add = (row: RowView): RowView => {
    if (row.name !== session) return row;
    const lines = row.hover.map(({ checkRecoveryFor: _, ...line }) => line);
    const rule = lines.findIndex(line => line.kind === 'rule');
    const at = rule < 0 ? lines.length : rule;
    return { ...row, hover: [...lines.slice(0, at), ...found, ...lines.slice(at)] };
  };
  return { ...tree, pinned: tree.pinned.map(add), unmanaged: tree.unmanaged.map(add), groups: tree.groups.map(group => ({ ...group, rows: group.rows.map(add) })) };
}

export function buildTree(rows: SessionRow[], input: ViewInput): TreeView {
  const groups = new Map<string, RowView[]>();
  const unmanaged: RowView[] = [];
  const pinnedRows: RowView[] = [];
  const pinned = input.pinned ?? new Set<string>();
  const view = (row: SessionRow): RowView => {
    const shown = { ...rowView(row, input), pinned: pinned.has(row.stateKey ?? row.name) };
    const pinnedView = shown.pinned ? { ...shown, contextValue: `${shown.contextValue} pinned` } : shown;
    const due = input.reminders?.get(row.name);
    if (due === undefined) return pinnedView;
    const at = new Date(due);
    return {
      ...pinnedView,
      reminder: at.toISOString(),
      contextValue: `${pinnedView.contextValue} reminder`,
      hover: [...pinnedView.hover, { icon: 'clock', text: `Reminder at ${at.toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' })}` }],
    };
  };
  for (const row of [...rows].sort(compareRecent)) {
    if (pinned.has(row.stateKey ?? row.name)) {
      pinnedRows.push({ ...view(row), ...(row.managed ? { folder: folderLabel(row.cwd) } : {}) });
      continue;
    }
    if (!row.managed) {
      unmanaged.push(view(row));
      continue;
    }
    const list = groups.get(row.cwd) ?? [];
    list.push(view(row));
    groups.set(row.cwd, list);
  }
  const folders = input.workspaceFolders ?? [];
  // With no workspace folder there is no place to tell: every group shows as a plain folder (spec §6).
  const place = (cwd: string): Place => folders.length ? placeOf(cwd, folders) : 'inside';
  const marks = folders.length > 1 ? familyMarks(folders) : [];
  const family = (cwd: string): Family | undefined => {
    const at = familyOf(cwd, folders);
    return marks[at] && { ...marks[at], root: place(cwd) !== 'inside', name: folderLabel(folders[at]) };
  };
  const placeText = (cwd: string) => (place(cwd) === 'inside' && family(cwd) ? `Inside workspace folder ${family(cwd)!.name}` : PLACE_TEXT[place(cwd)]);
  const ordered = [...groups.entries()]
    .map(([cwd, list]) => ({
      cwd,
      label: folderLabel(cwd),
      place: place(cwd),
      order: familyOf(cwd, folders),
      ...(family(cwd) ? { family: family(cwd) } : {}),
      branch: input.branch(cwd),
      hover: [
        { icon: '', text: folderLabel(cwd), copyValue: folderLabel(cwd), copyLabel: 'folder name', kind: 'title' as const },
        { icon: 'folder', text: shortPath(cwd, folders, input.home), full: cwd, copyValue: cwd, copyLabel: 'folder path', kind: 'path' as const },
        ...(input.branch(cwd) ? [{ icon: 'git-branch', text: `Current worktree branch: ${input.branch(cwd)}`, copyValue: input.branch(cwd), copyLabel: 'branch' }] : []),
        ...(folders.length ? [{ icon: PLACE_CODICON[place(cwd)], text: placeText(cwd) }] : []),
      ],
      attention: (list.some((r) => r.attention === 'waiting') ? 'waiting' : list.some((r) => r.attention === 'unread') ? 'unread' : '') as Attention,
      rows: list,
    }))
    .sort((a, b) => compareFolders({ ...a, family: a.order }, { ...b, family: b.order }))
    .map(({ order: _order, ...group }) => group);
  const arranged = applyGroupOrder(ordered, input.groupOrder ?? []);
  const own = (group: { place: Place }) => group.place === 'workspace';
  return {
    pinned: pinnedRows,
    // This window's folder leads whatever order is saved (spec §6).
    groups: [...arranged.filter(own), ...arranged.filter((group) => !own(group))],
    unmanaged,
    waiting: rows.filter((r) => r.live && r.state === 'waiting').length,
  };
}

export interface Transition {
  name: string;
  /** What the row is called, when the core gave one (spec §4.4). */
  label?: string;
  /** A reminder is not a state change; it notifies like one (spec §6). */
  state: 'waiting' | 'done' | 'reminder';
  note: string;
}

/** Sessions that just started waiting or finished, comparing two refreshes. */
export function transitions(previous: SessionRow[], next: SessionRow[]): Transition[] {
  const before = new Map(previous.map((r) => [r.name, r.state]));
  return next
    .filter((r) => r.live && (r.state === 'waiting' || r.state === 'done') && before.has(r.name) && before.get(r.name) !== r.state)
    .map((r) => ({ name: r.name, label: r.label, state: r.state as 'waiting' | 'done', note: r.note }));
}

/**
 * The folder the explorer should follow for a session: its cwd, when that is
 * inside one of the workspace folders. Outside them the explorer cannot show
 * it without changing the workspace, which would reload the window.
 */
export function explorerTarget(cwd: string, workspaceFolders: string[]): string | undefined {
  const norm = (p: string) => p.replace(/\/+$/, '');
  const target = norm(cwd);
  return workspaceFolders.some((f) => target === norm(f) || target.startsWith(`${norm(f)}/`)) ? target : undefined;
}

/**
 * The next session needing the user, after `current`: sessions waiting for
 * them first, then unread ones, each most recently active first, wrapping around.
 */
export function nextAttention(rows: SessionRow[], unread: ReadonlySet<string>, current?: string): string | undefined {
  const live = rows.filter((r) => r.live && r.managed);
  const waiting = live.filter((r) => r.state === 'waiting').sort(compareRecent).map((r) => r.name);
  const others = live.filter((r) => r.state !== 'waiting' && unread.has(r.name)).sort(compareRecent).map((r) => r.name);
  const order = [...waiting, ...others];
  if (order.length === 0) return undefined;
  const at = current ? order.indexOf(current) : -1;
  return order[(at + 1) % order.length];
}

export interface LauncherValues {
  agent: string;
  /** Absolute folder the session runs in. */
  cwd: string;
  /** `cwd` relative to the workspace folder containing it; empty at that folder or outside all. */
  relative: string;
  /** The folder's base name. */
  name: string;
}

/**
 * Fill a custom launcher command's placeholders (spec §6). Works word by word:
 * a placeholder's value is shell-quoted as one word (spaces kept), and a word
 * that is only an empty placeholder is dropped.
 */
export function renderLauncher(template: string, values: LauncherValues): string {
  return template
    .trim()
    .split(/\s+/)
    .map((word) => {
      const only = /^\{(agent|cwd|relative|name)\}$/.exec(word);
      if (only) return values[only[1] as keyof LauncherValues] === '' ? '' : shellQuote(values[only[1] as keyof LauncherValues]);
      return word.replace(/\{(agent|cwd|relative|name)\}/g, (_, key: keyof LauncherValues) => shellQuote(values[key]));
    })
    .filter((word) => word !== '')
    .join(' ');
}

/** A launcher without `{agent}` chooses the agent itself (spec §6). */
export function launcherPicksAgent(template: string): boolean {
  return template.trim() !== '' && !template.includes('{agent}');
}

/**
 * Folder for a new session when the user did not name one: the folder of the
 * session shown in the main terminal, else the only workspace folder.
 */
export function defaultFolder(shownCwd: string | undefined, workspaceFolders: string[]): string | undefined {
  if (shownCwd) return shownCwd;
  return workspaceFolders.length === 1 ? workspaceFolders[0] : undefined;
}

/** `cwd` relative to the workspace folder that contains it, or '' (spec §6). */
export function relativeToWorkspace(cwd: string, workspaceFolders: string[]): string {
  const target = cwd.replace(/\/+$/, '');
  for (const folder of [...workspaceFolders].sort((a, b) => b.length - a.length)) {
    const base = folder.replace(/\/+$/, '');
    if (target === base) return '';
    if (target.startsWith(`${base}/`)) return target.slice(base.length + 1);
  }
  return '';
}

/** Native quick-pick data; names remain exact identity keys even with duplicate titles. */
export function sessionChoices(rows: readonly SessionRow[]): { label: string; description: string; detail: string; session: string }[] {
  return [...rows].sort(compareRecent).map((row) => ({
    label: row.label ?? row.name,
    description: [getAdapter(row.agent)?.displayName ?? row.agent, row.live ? 'Running' : 'Stopped', row.recovery && row.recovery !== 'confirmed' ? `Recovery ${row.recovery}` : ''].filter(Boolean).join(' · '),
    detail: [row.label && row.label !== row.name ? row.name : row.agentSessionName || row.topic, row.cwd].filter(Boolean).join(' · '),
    session: row.name,
  }));
}

/** Rename input check, shown while typing; the core owns the rule. */
export function sessionNameProblem(value: string): string | undefined {
  const issue = sessionNameIssue(value);
  if (!issue || !value.trim()) return issue;
  return `${issue} For example: ${suggestSessionName(value)}`;
}

