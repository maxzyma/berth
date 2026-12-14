/**
 * Agent adapters (spec §8, implementation §3).
 *
 * `source` records where each row's commands and events come from:
 * - `help <version>`: checked against the CLI's own --help on that version;
 * - `cmux`: follows cmux's handling of that agent (reference commit in spec §8);
 * - `docs`: the CLI's official documentation (links in spec §8).
 * No code is taken from other projects; facts about the CLIs are restated here.
 */

export type AgentState = 'working' | 'waiting' | 'done' | '';

export interface HookEvents {
  /** Events whose payload carries the agent session id. */
  start: string[];
  working: string[];
  waiting: string[];
  done: string[];
  /** Events that clear activity without reporting successful completion. */
  idle?: string[];
}

/** Hook file formats Berth can write (see hook-files.ts). */
export type HookTarget =
  | 'claude-settings'
  | 'codex-hooks'
  | 'antigravity-hooks'
  | 'qoder-settings'
  | 'cursor-hooks'
  | 'copilot-hooks'
  | 'kimi-config'
  | 'opencode-plugin';

export type OptionArity = boolean | 'many' | 'optional';

export interface Adapter {
  id: string;
  displayName: string;
  binary: string;
  launch: string;
  /** Absent when the agent cannot resume an agent session. */
  resume?: string;
  /** Options kept on resume; value says whether the option takes an argument. */
  keep: Record<string, OptionArity>;
  /** Known options omitted from recovery; arity still controls parsing. */
  discard?: Record<string, OptionArity>;
  /** Where Berth writes hooks for this agent, when it supports them. */
  hookTarget?: HookTarget;
  /** Each configured hook may still need native runtime trust review. */
  requiresHookTrust?: boolean;
  events: HookEvents;
  /** For a waiting event that also fires for other reasons: whether this payload asks for the user. */
  waitingWhen?: (payload: Record<string, unknown>, event: string) => boolean;
  /** A registered activity event can instead report an interrupted turn. */
  idleWhen?: (event: string, payload: Record<string, unknown>) => boolean;
  /**
   * The agent's own state snapshot, delivered to a command slot beside its hooks (spec §4.3).
   * `state` reads the payload: `''` is idle, undefined says nothing.
   */
  snapshot?: { event: string; state(payload: Record<string, unknown>): AgentState | undefined };
  /**
   * How a renamed session's name reaches the agent's session name
   * (spec §4.2.1), beyond launch naming, which a `{name}` placeholder in
   * launch/resume gives. `protocol` names it through the agent's interface at
   * once; `hook` returns it from the agent's next hook that accepts a title.
   * Neither touches the agent's terminal. `command` is the fallback for agents
   * with neither: an in-session command typed only after the user confirms,
   * offered from the version it was verified on (`since`).
   */
  naming?: { protocol?: 'codex-app-server'; hook?: { events: string[]; follows?: boolean }; command?: { line: string; since: string; maxLength: number } };
  /** Flag that names a new agent session; passed only with a name the user chose (spec §4.2.1). */
  nameFlag?: string;
  source: string;
}

const noEvents: HookEvents = { start: [], working: [], waiting: [], done: [] };

const claudeEvents: HookEvents = {
  start: ['SessionStart'],
  working: ['UserPromptSubmit', 'PostToolBatch'],
  waiting: ['PermissionRequest', 'Notification'],
  done: ['Stop'],
  idle: ['StopFailure'],
};

export const ADAPTERS: Adapter[] = [
  {
    id: 'claude',
    displayName: 'Claude Code',
    binary: 'claude',
    launch: 'claude {args}',
    resume: 'claude --resume {agent_session_id} {args}',
    nameFlag: '--name',
    // Hook output `sessionTitle` (SessionStart, UserPromptSubmit), documented; verified with 2.1.310.
    naming: { hook: { events: ['SessionStart', 'UserPromptSubmit'], follows: true } },
    keep: {
      '--model': true,
      '--permission-mode': true,
      '--dangerously-skip-permissions': false,
      '--add-dir': 'many',
      '--settings': true,
      '--mcp-config': 'many',
      '--strict-mcp-config': false,
      '--restricted': false, '--safe-mode': false, '--bare': false,
      '--setting-sources': true, '--tools': 'many',
      '--allowedTools': 'many', '--allowed-tools': 'many',
      '--disallowedTools': 'many', '--disallowed-tools': 'many',
      '--allow-dangerously-skip-permissions': false,
      '--agent': true,
    },
    discard: { '--name': true, '--resume': 'optional', '-r': 'optional', '--continue': false, '-c': false, '--print': false, '-p': false, '--append-system-prompt': true, '--system-prompt': true, '--session-id': true, '--fork-session': false, '--output-format': true, '--input-format': true, '--verbose': false },
    hookTarget: 'claude-settings',
    events: claudeEvents,
    waitingWhen: (p, event) => event === 'PermissionRequest' || (typeof p.notification_type === 'string'
      ? p.notification_type === 'permission_prompt' : /permission/i.test(String(p.message ?? ''))),
    source: 'help 2.1.310; official hooks reference (2026-11-01)',
  },
  {
    id: 'codex',
    displayName: 'Codex CLI',
    binary: 'codex',
    launch: 'codex {args}',
    resume: 'codex resume {agent_session_id} {args}',
    // App-server `thread/name/set`, verified with Codex 0.166.
    naming: { protocol: 'codex-app-server' },
    keep: {
      '--model': true,
      '-m': true,
      '--sandbox': true,
      '-s': true,
      '--ask-for-approval': true,
      '-a': true,
      '--profile': true,
      '-p': true,
      '--config': true,
      '-c': true,
      '--dangerously-bypass-approvals-and-sandbox': false,
      '--dangerously-bypass-hook-trust': false, '--approve-for-me': false,
      '--enable': true, '--disable': true, '--add-dir': true, '--search': false,
      '--no-alt-screen': false, '--no-daemon': false, '--remote': true, '--remote-auth-token-env': true,
    },
    discard: { '--last': false, '--all': false, '--cd': true, '-C': true },
    hookTarget: 'codex-hooks',
    requiresHookTrust: true,
    events: { start: ['SessionStart'], working: ['UserPromptSubmit', 'PostToolUse'], waiting: ['PermissionRequest'], done: ['Stop'], idle: ['Interrupt'] },
    source: 'help 0.166.0 (commands); official hooks documentation (2026-11-01)',
  },
  {
    id: 'antigravity',
    displayName: 'Antigravity CLI',
    binary: 'agy',
    launch: 'agy {args}',
    resume: 'agy --conversation {agent_session_id} {args}',
    keep: { '--model': true, '--mode': true, '--effort': true, '--agent': true, '--project': true, '--add-dir': 'many', '--sandbox': false, '--dangerously-skip-permissions': false },
    discard: { '--conversation': true, '--resume': true, '-r': true, '--continue': false, '-c': false, '--print': true, '--prompt': true, '-p': true, '--prompt-interactive': true, '-i': true, '--new-project': false },
    hookTarget: 'antigravity-hooks',
    // Its hooks have no permission or cancel event; waiting and idle come from the snapshot (spec §4.3).
    events: { start: ['SessionStart'], working: ['PreInvocation'], waiting: [], done: ['Stop'] },
    snapshot: {
      event: 'Status',
      state: (p) => p.agent_state === 'idle' ? ''
        : p.tool_confirmation_pending === true ? 'waiting'
          : p.agent_state === 'working' || p.agent_state === 'tool_use' ? 'working' : undefined,
    },
    idleWhen: (event, p) => event === 'Stop' && typeof p.error === 'string' && p.error !== '',
    source: 'help 1.5.27; official hooks and conversations documentation (2026-12-10); one native print-mode run recorded events and fields',
  },
  {
    id: 'opencode',
    displayName: 'OpenCode',
    binary: 'opencode',
    launch: 'opencode {args}',
    resume: 'opencode --session {agent_session_id} {args}',
    // Berth's plugin applies a returned title with client.session.update (SDK `body.title`); read from 1.19.5.
    naming: { hook: { events: ['session.status'] } },
    keep: { '--model': true, '-m': true, '--agent': true },
    discard: { '--session': true, '-s': true, '--continue': false, '-c': false, '--prompt': true },
    hookTarget: 'opencode-plugin',
    events: { start: ['session.created', 'session.updated'], working: ['session.status', 'permission.replied'], waiting: ['permission.asked'], done: ['session.idle'], idle: ['session.error'] },
    source: 'docs (plugins); cmux',
  },
  {
    id: 'copilot',
    displayName: 'GitHub Copilot CLI',
    binary: 'copilot',
    launch: 'copilot {args}',
    resume: 'copilot --resume={agent_session_id} {args}',
    // `/rename [NAME]` (CLI command reference); SDK `session.name.set` limits names to 100 characters.
    naming: { command: { line: '/rename {name}', since: '1.0.107', maxLength: 100 } },
    keep: {
      '--model': true, '--reasoning-effort': true, '--allow-all-tools': false, '--add-dir': true,
      '--allow-tool': 'many', '--deny-tool': 'many', '--no-auto-update': false,
      '--disable-client-telemetry': false, '--disable-builtin-mcps': false,
      '--no-custom-instructions': false, '--no-ask-user': false,
    },
    discard: {
      '--resume': 'optional', '-r': 'optional', '--continue': false,
      '--prompt': true, '-p': true, '--interactive': true, '-i': true,
      '--name': true, '-n': true, '--session-id': true,
    },
    hookTarget: 'copilot-hooks',
    events: { start: ['sessionStart'], working: ['userPromptSubmitted'], waiting: ['notification'], done: ['agentStop'] },
    waitingWhen: (p) => /permission/i.test(String(p.notification_type ?? p.notificationType ?? '')),
    source: 'cmux; official Copilot hooks reference (2026-11-01); native 1.0.105 fixture',
  },
  {
    id: 'cursor',
    displayName: 'Cursor CLI',
    binary: 'cursor-agent',
    launch: 'cursor-agent {args}',
    resume: 'cursor-agent --resume {agent_session_id} {args}',
    keep: { '--model': true, '--force': false },
    discard: { '--resume': true, '--print': false, '-p': false, '--output-format': true },
    hookTarget: 'cursor-hooks',
    events: { start: ['sessionStart'], working: ['beforeSubmitPrompt'], waiting: [], done: ['stop'] },
    idleWhen: (event, payload) => event === 'stop' && payload.status !== 'completed',
    source: 'help 2025.09.12 (commands); release 2026-01-16 (lifecycle hooks); native version acceptance pending; cmux',
  },
  {
    id: 'kimi',
    displayName: 'Kimi CLI',
    binary: 'kimi',
    launch: 'kimi {args}',
    resume: 'kimi --session {agent_session_id} {args}',
    // `/title [<text>]` (alias `/rename`, at most 200 characters) in the Kimi Code docs for 2.5.2.
    naming: { command: { line: '/title {name}', since: '2.5.2', maxLength: 200 } },
    keep: { '--add-dir': true, '--model': true, '-m': true, '--yolo': false, '-y': false, '--auto': false, '--plan': false },
    discard: { '--session': true, '--continue': false, '--print': false, '--prompt': true, '--work-dir': true, '--agent': true, '--agent-file': true },
    hookTarget: 'kimi-config',
    events: { start: ['SessionStart'], working: ['UserPromptSubmit', 'PermissionResult'], waiting: ['PermissionRequest'], done: ['Stop'], idle: ['Interrupt', 'StopFailure'] },
    source: 'help 0.31.1 (commands); docs (hooks); cmux',
  },
  {
    id: 'qoder',
    displayName: 'Qoder CLI',
    binary: 'qodercli',
    launch: 'qodercli {args}',
    resume: 'qodercli --resume {agent_session_id} {args}',
    nameFlag: '--name',
    // UserPromptSubmit output `sessionTitle` (docs: "a suggested session title"); read from 1.0.48.
    naming: { hook: { events: ['UserPromptSubmit'] } },
    keep: { '--model': true, '--yolo': false, '--permission-mode': true, '--dangerously-skip-permissions': false, '--allowed-mcp-server-names': true, '--tools': 'many', '--allowed-tools': true, '--disallowed-tools': true, '--mcp-config': true, '--strict-mcp-config': false, '--setting-sources': true },
    discard: { '--name': true, '--resume': true, '--continue': false, '--print': false, '-p': false },
    hookTarget: 'qoder-settings',
    events: { start: ['SessionStart'], working: ['UserPromptSubmit', 'PostToolUse', 'PostToolUseFailure'], waiting: ['PermissionRequest'], done: ['Stop'], idle: ['StopFailure'] },
    idleWhen: (event, payload) => event === 'PostToolUseFailure' && payload.is_interrupt === true,
    source: 'help 1.0.48 (commands); official hooks documentation (2026-11-01)',
  },
  {
    id: 'shell',
    displayName: 'Shell',
    binary: '',
    launch: '',
    keep: {},
    events: noEvents,
    source: 'built-in',
  },
];

export function getAdapter(id: string): Adapter | undefined {
  return ADAPTERS.find((adapter) => adapter.id === id);
}

export function stateForEvent(adapter: Adapter, event: string): AgentState | undefined {
  if (adapter.events.working.includes(event)) return 'working';
  if (adapter.events.waiting.includes(event)) return 'waiting';
  if (adapter.events.done.includes(event)) return 'done';
  if (adapter.events.idle?.includes(event)) return '';
  return undefined;
}
