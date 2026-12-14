/**
 * V1–V7 without a VS Code window: the controller and view model run against a
 * fake editor host and a real, isolated tmux server (implementation §5.3).
 */
import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { shellQuote, connections, handoffTerminalClients, type Context } from '@berthdev/berth';
import { spawn, spawnSync } from 'node:child_process';
import { chmodSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { Controller, type Host, type TerminalRole } from '../src/controller.js';
import { sessionChoices, buildTree, defaultFolder, explorerTarget, shortPath, launcherPicksAgent, nextAttention, orderAgents, placeOf, relativeToWorkspace, renderLauncher, sessionNameProblem, transitions, type Transition } from '../src/model.js';
import { reminderChoices } from '../src/reminders.js';
import { layoutChanges, staleProgressDescription, withoutProgressDescription } from '../src/layoutSettings.js';
import { hoverDelay } from '../src/model.js';
import { applyGroupOrder, moveGroup, savedGroupOrder, shiftGroup } from '../src/groupOrder.js';

interface Sandbox {
  socket: string;
  env: NodeJS.ProcessEnv;
  ctx: () => Context;
  cli: (...args: string[]) => { status: number; stdout: string; stderr: string };
  tmux: (...args: string[]) => string;
  makeDir: (name: string) => string;
}
type Helpers = {
  sandbox: (t: TestContext) => Sandbox;
  killServer: (sb: Sandbox) => void;
  waitFor: <T>(check: () => T | undefined | false, what: string, timeoutMs?: number) => Promise<T>;
};
const helpersPath = '../../../core/dist/test/helpers.js';
const { sandbox, killServer, waitFor } = (await import(helpersPath)) as Helpers;

class FakeHost implements Host {
  ownerWorkspace() { return "test-workspace"; }
  claimStartup() { return true; }
  terminals: { session: string; argv: string[]; role: TerminalRole; cwd?: string; newlyCreated?: boolean }[] = [];
  notified: Transition[] = [];
  shown: string[] = [];
  /** pid of a real tmux client standing in for the main terminal, when a test provides one. */
  mainPid?: number;
  localPids = new Set<number>();
  terminalPids() { return this.localPids; }
  main?: string;
  openTerminal(session: string, argv: string[], role: TerminalRole, cwd?: string, options?: { newlyCreated: boolean }) {
    this.terminals.push({ session, argv, role, cwd, newlyCreated: options?.newlyCreated });
    if (role === 'main') { this.main = session; if (!session) this.mainPid ??= process.pid; }
  }
  async mainTerminalPid() {
    return this.main !== undefined ? this.mainPid : undefined;
  }
  async focusExisting(session: string) {
    if (!this.terminals.some(terminal => terminal.session === session)) return false;
    this.main = session;
    this.shown.push(session);
    return true;
  }

  pins = new Set<string>();
  reminderTimes = new Map<string, number>();
  reminders() {
    return this.reminderTimes;
  }
  saveReminders(entries: ReadonlyMap<string, number>) {
    this.reminderTimes = new Map(entries);
  }
  pinned() {
    return this.pins;
  }
  savePinned(names: readonly string[]) {
    this.pins = new Set(names);
  }
  renameSession(from: string, to: string) {
    if (this.main === from) this.main = to;
    this.terminals = this.terminals.map((terminal) => terminal.session === from ? { ...terminal, session: to } : terminal);
  }
  sessionsHere() {
    return new Set([...(this.main ? [this.main] : []), ...this.terminals.filter((t) => t.role === 'side').map((t) => t.session)]);
  }
  closeTerminals(session: string) {
    this.terminals = this.terminals.filter((t) => t.session !== session);
    if (this.main === session) this.main = undefined;
  }
  notify(t: Transition) {
    this.notified.push(t);
  }
  suggested: string[] = [];
  suggestHooks(agent: string) {
    this.suggested.push(agent);
  }
}

function attachPty(socket: string, session: string) {
  const command = ['tmux', '-L', socket, 'attach-session', '-t', `=${session}`];
  const args = process.platform === 'darwin' ? ['-q', '/dev/null', ...command]
    : ['-q', '-c', command.map(shellQuote).join(' '), '/dev/null'];
  return spawn('script', args, { env: { ...process.env, TERM: 'xterm-256color' }, stdio: 'ignore' });
}

function setup(t: TestContext) {
  const sb = sandbox(t);
  const host = new FakeHost();
  return { sb, host, controller: new Controller(sb.ctx(), host) };
}

test('V1 the session view groups by cwd, shows state and counts waiting sessions', (t) => {
  const { sb, controller } = setup(t);
  const a = sb.makeDir('alpha');
  sb.cli('new', 'claude', '--cwd', a, '--name', 'a1');
  sb.cli('new', 'codex', '--cwd', a, '--name', 'a2');
  sb.cli('new', 'kimi', '--cwd', sb.makeDir('beta'), '--name', 'b1');
  sb.tmux('new-session', '-d', '-s', 'plain', 'sleep 3600');
  sb.cli('stamp', '--session', 'a1', 'state=waiting', 'note=needs approval', 'agentSessionId=x');
  const { tree } = controller.refresh();
  assert.deepEqual(tree.groups.map((g) => [g.label, g.rows.map((r) => r.name).sort()]), [
    ['alpha', ['a1', 'a2']],
    ['beta', ['b1']],
  ]);
  // Line one: name, agent, badge; line two: what the agent said; the hover card has the rest.
  // Order within a group follows activity (V16); look rows up by name.
  const row = (name: string) => tree.groups[0].rows.find((r) => r.name === name)!;
  const a1 = row('a1');
  const a2 = row('a2');
  assert.deepEqual([a1.label, a1.agent, a1.icon, a1.badge, a1.subtitle, a1.subtitleKind], ['a1', 'claude', 'waiting', '!', 'needs approval', 'note']);
  assert.equal(a2.subtitle, '', 'nothing to read while idle without a topic');
  assert.deepEqual(a1.hover.map((l) => [l.kind ?? '', l.icon, l.text]).slice(0, 3), [
    ['title', '', 'a1'],
    ['quote', 'comment', 'needs approval'],
    ['rule', '', ''],
  ]);
  assert.deepEqual(a1.hover[0].chip, { icon: 'bell-dot', text: 'Waiting for you', tone: 'waiting' }, 'state is a chip on the title');
  assert.equal(a2.hover[0].chip, undefined, 'idle shows no chip');
  assert.equal(shortPath('/h/ws/projects/x', ['/h/ws'], '/h'), 'ws/projects/x');
  assert.equal(shortPath('/h/other', ['/h/ws'], '/h'), '~/other');
  assert.ok(a1.hover.filter((l) => l.kind !== 'title' && l.kind !== 'rule').every((l) => l.icon), 'every detail line has its icon');
  assert.equal(a1.attention, 'waiting');
  assert.equal(tree.groups[0].attention, 'waiting', 'a group carries its most urgent session');
  assert.equal(tree.groups[1].attention, '');
  assert.ok(!a2.hover.some((l) => /automatic recovery is unavailable/.test(l.text)), 'live details do not delegate recovery diagnosis');
  assert.equal(a2.badge, '', 'idle and read: no badge');
  assert.deepEqual(tree.unmanaged.map((r) => r.name), ['plain']);
  assert.equal(tree.waiting, 1);
});

test('V2 selection preserves other attachments and reuses the matching terminal', async (t) => {
  const { sb, host, controller } = setup(t);
  sb.cli('new', 'claude', '--cwd', sb.makeDir('a'), '--origin', 'iterm2');
  sb.cli('new', 'claude', '--cwd', sb.makeDir('b'));
  controller.refresh();
  await controller.show('a');
  assert.deepEqual(host.terminals.map((x) => [x.session, x.role]), [['a', 'main']]);
  assert.deepEqual(host.terminals[0].argv.slice(-3), ['attach-session', '-t', '=a']);
  assert.equal(sb.tmux('display-message', '-p', '-t', '=a:', '#{@berth_origin}').trim(), 'vscode', 'showing here moves origin');

  // A real tmux client stands in for the main terminal.
  const client = attachPty(sb.socket, 'a');
  t.after(() => client.kill());
  const pid = await waitFor(() => Number(sb.tmux('list-clients', '-t', '=a', '-F', '#{client_pid}').trim()) || undefined, 'client attached', 20_000);
  host.mainPid = pid;
  await controller.show('b');
  assert.equal(host.terminals.length, 2, 'each session retains its own terminal');
  assert.equal(sb.tmux('list-clients', '-F', '#{client_pid} #{session_name}').trim(), `${pid} a`, 'original client stays on a');
  await controller.show('a');
  await controller.show('b');
  assert.equal(host.terminals.length, 2, 'repeated selection does not duplicate terminals');
  assert.deepEqual(host.shown, ['a', 'b']);

  sb.cli('stamp', '--session', 'b', 'agentSessionId=conv-b');
  sb.cli('snapshot');
  killServer(sb);
  host.main = undefined;
  await controller.show('b');
  assert.ok(sb.ctx().tmux.hasSession('b'), 'stopped session rebuilt on select');
});

test('V2 open to the side adds a terminal next to the main one', async (t) => {
  const { sb, host, controller } = setup(t);
  sb.cli('new', 'claude', '--cwd', sb.makeDir('a'));
  sb.cli('new', 'claude', '--cwd', sb.makeDir('b'));
  await controller.show('a');
  await controller.openToSide('b');
  assert.deepEqual(host.terminals.map((x) => [x.session, x.role]), [['a', 'main'], ['b', 'side']]);
  assert.deepEqual([...host.sessionsHere()].sort(), ['a', 'b']);
});

test('V2 the explorer follows a session only inside the workspace', () => {
  assert.equal(explorerTarget('/w/proj/sub/', ['/w/proj']), '/w/proj/sub');
  assert.equal(explorerTarget('/w/proj', ['/w/proj/']), '/w/proj');
  assert.equal(explorerTarget('/w/project-other', ['/w/proj']), undefined);
  assert.equal(explorerTarget('/elsewhere', ['/w/proj']), undefined);
});

test('V3 new / detach / rename / kill / adopt act on the test server', async (t) => {
  const { sb, host, controller } = setup(t);
  const dir = sb.makeDir('v3');
  const name = await controller.newSession('claude', dir);
  assert.equal(name, 'v3');
  assert.equal(sb.tmux('display-message', '-p', '-t', '=v3:', '#{@berth_origin}').trim(), 'vscode');
  assert.equal(host.terminals.length, 1);
  await controller.detach('v3');
  assert.equal(host.terminals.length, 1, 'detach does not dispose a terminal from cached ownership');
  assert.ok(sb.ctx().tmux.hasSession('v3'), 'detach keeps the session');
  await controller.rename('v3', 'v3b');
  assert.ok(sb.ctx().tmux.hasSession('v3b'));
  sb.tmux('new-session', '-d', '-s', 'loose', 'sleep 3600');
  controller.adopt('loose', 'antigravity');
  assert.equal(sb.tmux('display-message', '-p', '-t', '=loose:', '#{@berth_agent}').trim(), 'antigravity');
  controller.kill('v3b');
  assert.ok(!sb.ctx().tmux.hasSession('v3b'));
  const sub = sb.makeDir('ws/projects/p one');
  const ws = sub.replace(/\/projects\/p one$/, '');
  await controller.newSession('codex', sub, '/x/open --cli {agent} {relative} # {name} {cwd}', [ws]);
  const launched = host.terminals.at(-1)!;
  assert.equal(launched.role, 'main', 'the launcher runs in the session terminal');
  assert.equal(launched.cwd, sub);
  assert.equal(launched.argv.at(-1), `/x/open --cli codex 'projects/p one' # 'p one' '${sub}'`);
});

test('V4 startup rebuilds vscode sessions and shows one in the main terminal', async (t) => {
  const { sb, host, controller } = setup(t);
  sb.cli('new', 'claude', '--cwd', sb.makeDir('mine'), '--origin', 'vscode');
  sb.cli('new', 'claude', '--cwd', sb.makeDir('term'), '--origin', 'iterm2');
  sb.cli('new', 'claude', '--cwd', sb.makeDir('gone'), '--origin', 'vscode');
  sb.cli('stamp', '--session', 'gone', 'agentSessionId=conv-gone', 'ownerWorkspace=test-workspace');
  sb.cli('snapshot');
  killServer(sb);
  assert.equal(await controller.startup(), 'gone');
  assert.ok(sb.ctx().tmux.hasSession('gone'), 'missing vscode session rebuilt');
  assert.deepEqual(host.terminals.map((x) => [x.session, x.role]), [['gone', 'main']]);
  assert.equal(await controller.startup(), undefined, 'a window that already shows a session is left alone');
});

test('V5 layout leaves the tab description alone: terminal editor tabs show ${progress} as literal codicon text', () => {
  for (const current of [undefined, '${local}${separator}${cwdFolder}']) {
    const changes = layoutChanges((k) => (k === 'terminal.integrated.tabs.description' ? current : undefined), false);
    assert.equal(changes.some((c) => c.key === 'terminal.integrated.tabs.description'), false);
    assert.equal(changes.some((c) => String(c.value).includes('${progress}')), false);
  }
});

test('V5 the managed Profile drops the ${progress} description only while it still holds the value Berth wrote', () => {
  const written = '${progress}${separator}${task}${separator}${local}${separator}${cwdFolder}';
  const recorded = { 'terminal.integrated.tabs.description': written, 'workbench.sideBar.location': 'right' };
  assert.equal(staleProgressDescription(recorded, written), true);
  assert.equal(staleProgressDescription(recorded, '${progress} ${local}'), false, 'a value the user changed stays');
  assert.equal(staleProgressDescription(recorded, undefined), false, 'nothing to remove');
  assert.equal(staleProgressDescription({ 'terminal.integrated.tabs.description': '${local}' }, '${local}'), false, 'Berth did not add ${progress}');
  assert.equal(staleProgressDescription({}, written), false, 'a value Berth did not record is not Berth\'s');
  assert.deepEqual(withoutProgressDescription(recorded), { 'workbench.sideBar.location': 'right' }, 'a retried preparation no longer writes it');
  assert.deepEqual(withoutProgressDescription({ 'workbench.sideBar.location': 'right' }), { 'workbench.sideBar.location': 'right' });
});

test('V6 waiting and done produce one notification each and mark the row unread', async (t) => {
  const { sb, host, controller } = setup(t);
  sb.cli('new', 'claude', '--cwd', sb.makeDir('v6'));
  controller.refresh();
  sb.cli('stamp', '--session', 'v6', 'state=working');
  controller.refresh();
  sb.cli('stamp', '--session', 'v6', 'state=waiting', 'note=Claude needs your permission');
  controller.refresh();
  controller.refresh();
  sb.cli('stamp', '--session', 'v6', 'state=done');
  const { tree } = controller.refresh();
  assert.deepEqual(host.notified.map((n) => n.state), ['waiting', 'done']);
  assert.equal(host.notified[0].note, 'Claude needs your permission');
  assert.equal(tree.groups[0].rows[0].unread, true);
  await controller.show('v6');
  assert.equal(controller.tree().groups[0].rows[0].unread, false);
});

test('V5 tab titles use the title tmux sends, keeping a template that already does', () => {
  const title = (current: unknown) => layoutChanges((k) => (k === 'terminal.integrated.tabs.title' ? current : undefined), false).find((c) => c.key === 'terminal.integrated.tabs.title')?.value;
  assert.equal(title(undefined), '${sequence}');
  assert.equal(title('${sequence}${separator}${cwdFolder}'), '${sequence}${separator}${cwdFolder}');
});

test('V7 the layout keeps the user\'s other auto-lock choices and adds terminal editors', () => {
  const lock = layoutChanges((k) => (k === 'workbench.editor.autoLockGroups' ? { 'workbench.editor.chatSession': true } : undefined), false)
    .find((c) => c.key === 'workbench.editor.autoLockGroups');
  assert.deepEqual(lock?.value, { 'workbench.editor.chatSession': true, terminalEditor: true });
});

test('V7 the layout preset writes only its listed settings, tab hiding off by default', () => {
  const keys = layoutChanges(() => undefined, false).map((c) => c.key);
  assert.deepEqual(keys, [
    'workbench.editor.autoLockGroups',
    'workbench.sideBar.location',
    'workbench.secondarySideBar.defaultVisibility',
    'terminal.integrated.enablePersistentSessions',
    'terminal.integrated.persistentSessionReviveProcess',
    'terminal.integrated.tabs.title',
  ]);
  const hidden = layoutChanges(() => undefined, true);
  assert.deepEqual(hidden.at(-1), { key: 'terminal.integrated.tabs.enabled', value: false });
  assert.equal(buildTree([], { here: new Set(), unread: new Set(), branch: () => '' }).waiting, 0);
});

test('V3 a launcher at the workspace root gets an empty {relative}', () => {
  assert.equal(relativeToWorkspace('/w/root', ['/w/root']), '');
  assert.equal(relativeToWorkspace('/w/root/a/b', ['/w/root', '/w/root/a']), 'b');
  assert.equal(relativeToWorkspace('/elsewhere', ['/w/root']), '');
  assert.equal(renderLauncher('open --cli {agent} {relative}', { agent: 'claude', cwd: '/w', relative: '', name: 'w' }), 'open --cli claude');
});

test('V3 after a launcher attaches, the main terminal learns its session from the tmux client', async (t) => {
  const { sb, host, controller } = setup(t);
  sb.cli('new', 'claude', '--cwd', sb.makeDir('l'));
  const client = attachPty(sb.socket, 'l');
  t.after(() => client.kill());
  host.mainPid = await waitFor(() => Number(sb.tmux('list-clients', '-t', '=l', '-F', '#{client_pid}').trim()) || undefined, 'client attached', 20_000);
  host.main = '';
  assert.equal(await controller.mainSession(), 'l');
});

test('V3 a session from a launcher that knows nothing of Berth is adopted with the chosen agent and its real directory', async (t) => {
  const { sb, host, controller } = setup(t);
  const chosen = sb.makeDir('ws');
  const project = sb.makeDir('ws/projects/real');
  await controller.newSession('codex', chosen, 'any-launcher {relative}', [chosen]);
  // The launcher: creates its own session, changes into the project, runs a shell.
  sb.tmux('new-session', '-d', '-s', 'from-launcher', '-c', chosen, `exec sh -c 'cd "${project}" && exec sleep 3600'`);
  await waitFor(() => sb.tmux('display-message', '-p', '-t', '=from-launcher:', '#{pane_current_path}').trim().endsWith('/projects/real'), 'launcher changed dir');
  assert.equal(await controller.settleLaunch('from-launcher', process.pid), true);
  const meta = sb.tmux('display-message', '-p', '-t', '=from-launcher:', '#{@berth_agent}|#{@berth_origin}|#{@berth_cwd}').trim();
  assert.match(meta, /^codex\|vscode\|.*\/ws\/projects\/real$/);
  assert.equal(await controller.settleLaunch('from-launcher', process.pid), false, 'settled once');
  assert.equal(host.terminals.at(-1)?.role, 'main');
});

test('V3 a launcher that stamps its own metadata keeps it', async (t) => {
  const { sb, controller } = setup(t);
  const dir = sb.makeDir('own');
  await controller.newSession('codex', dir, 'stamping-launcher', [dir]);
  sb.tmux('new-session', '-d', '-s', 'stamped', '-c', dir, 'sleep 3600');
  sb.cli('stamp', '--session', 'stamped', 'agent=kimi', `cwd=${dir}`, 'origin=none');
  await controller.settleLaunch('stamped', process.pid);
  assert.equal(sb.tmux('display-message', '-p', '-t', '=stamped:', '#{@berth_agent}|#{@berth_origin}').trim(), 'kimi|vscode');
});

test('V3 launcher values keep their spaces; showing an unmanaged session stamps nothing', async (t) => {
  assert.equal(
    renderLauncher('run  --dir {cwd} {relative}', { agent: 'a', cwd: '/x/two  spaces', relative: '', name: 'n' }),
    "run --dir '/x/two  spaces'",
  );
  const { sb, controller } = setup(t);
  sb.tmux('new-session', '-d', '-s', 'plain', 'sleep 3600');
  controller.refresh();
  await controller.show('plain');
  assert.equal(sb.tmux('display-message', '-p', '-t', '=plain:', '#{@berth_origin}|#{set-titles}').trim().split('|')[0], '');
});

test('V3 a pending launch never adopts a session that existed before it', async (t) => {
  const { sb, controller } = setup(t);
  const dir = sb.makeDir('old');
  sb.tmux('new-session', '-d', '-s', 'older', '-c', dir, 'sleep 3600');
  await new Promise((r) => setTimeout(r, 2100));
  await controller.newSession('claude', dir, 'launcher', [dir]);
  // tmux records creation in whole seconds; the launch started > 2 s after it.
  assert.equal(await controller.settleLaunch('older', process.pid), false);
  assert.equal(sb.tmux('display-message', '-p', '-t', '=older:', '#{@berth_agent}').trim(), '');
});

test('V12 a shell never goes through the launcher; a launcher without {agent} picks the agent itself', async (t) => {
  assert.equal(launcherPicksAgent('/x/open {relative}'), true);
  assert.equal(launcherPicksAgent('/x/open --cli {agent} {relative}'), false);
  assert.equal(launcherPicksAgent(''), false);
  assert.equal(defaultFolder('/shown', ['/a', '/b']), '/shown');
  assert.equal(defaultFolder(undefined, ['/a']), '/a');
  assert.equal(defaultFolder(undefined, ['/a', '/b']), undefined, 'ambiguous: ask');

  const { sb, host, controller } = setup(t);
  const dir = sb.makeDir('sh');
  const name = await controller.newSession('shell', dir, '/x/open --cli {agent} {relative}', [dir]);
  assert.equal(name, 'sh', 'Berth starts the shell itself');
  assert.equal(host.terminals.at(-1)?.newlyCreated, true, 'first attachment does not take over other clients');
  assert.ok(controller.tree().groups.some(group => group.rows.some(row => row.name === name)), 'new session is listed before the next inventory');
  assert.equal(host.terminals.at(-1)?.argv.join(' ').includes('/x/open'), false);

  // The launcher asked the user and started kimi: the pane runs a `kimi` binary.
  const bin = sb.makeDir('bin');
  writeFileSync(join(bin, 'kimi'), '#!/bin/sh\nsleep 3600\n');
  chmodSync(join(bin, 'kimi'), 0o755);
  await controller.newSession(undefined, dir, '/x/open {relative}', [dir]);
  assert.match(host.terminals.at(-1)!.argv.at(-1)!, /^\/x\/open$/);
  // A launcher's shell runs the agent as a child, the way `open` does.
  sb.tmux('new-session', '-d', '-s', 'picked', '-c', dir, `sh -c '${join(bin, 'kimi')} --flag; true'`);
  await waitFor(() => spawnSync('pgrep', ['-f', join(bin, 'kimi')]).status === 0, 'kimi running');
  assert.equal(await controller.settleLaunch('picked', process.pid), true);
  assert.equal(sb.tmux('display-message', '-p', '-t', '=picked:', '#{@berth_agent}').trim(), 'kimi');
});

test('V11 missing hooks remain discoverable without automatic install prompts', (t) => {
  const { sb, host, controller } = setup(t);
  sb.cli('new', 'kimi', '--cwd', sb.makeDir('k1'));
  sb.cli('new', 'kimi', '--cwd', sb.makeDir('k2'));
  sb.cli('new', 'shell', '--cwd', sb.makeDir('s1'));
  const { tree } = controller.refresh();
  controller.refresh();
  assert.deepEqual(host.suggested, [], 'inventory never prompts for hook installation');
  const k1 = tree.groups.flatMap((g) => g.rows).find((r) => r.name === 'k1')!;
  assert.match(k1.contextValue, /hooks-missing/);
  assert.ok(k1.hover.some((l) => l.kind === 'warning' && /hooks are not installed/.test(l.text)));
  sb.cli('hooks', 'install', 'kimi');
  const after = controller.refresh().tree.groups.flatMap((g) => g.rows).find((r) => r.name === 'k1')!;
  assert.doesNotMatch(after.contextValue, /hooks-missing/);
});

test('V1 the subtitle is the notification while it matters, else the topic', () => {
  const base = { name: 't', managed: true, agent: 'claude', cwd: '/w', agentSessionId: 'c', origin: 'vscode', note: '', topic: 'Fix the login bug', attachedClients: 0, live: true, hooks: 'installed' as const };
  const row = (state: string, note = '') => buildTree([{ ...base, state, note }], { here: new Set(), unread: new Set(), branch: () => 'main' }).groups[0].rows[0];
  assert.deepEqual([row('working').subtitle, row('working').subtitleKind], ['Fix the login bug', 'topic']);
  assert.deepEqual([row('waiting', 'Allow Bash?').subtitle, row('waiting', 'Allow Bash?').subtitleKind], ['Allow Bash?', 'note']);
  assert.equal(row('working').details, 'detached', 'shared branch belongs to the folder heading');
});

test('V1 a finished turn shows until the user has seen it; a new state replaces the old notification', (t) => {
  const row = { name: 'f', managed: true, agent: 'claude', cwd: '/w', agentSessionId: 'c', origin: 'vscode', state: 'done', note: 'All set', topic: '', attachedClients: 0, live: true, hooks: 'installed' as const };
  const view = (unread: boolean) => buildTree([row], { here: new Set(), unread: new Set(unread ? ['f'] : []), branch: () => '' }).groups[0].rows[0];
  assert.deepEqual([view(true).icon, view(true).badge, view(true).attention, view(true).subtitle], ['done', '•', 'unread', 'All set']);
  assert.deepEqual([view(false).icon, view(false).badge, view(false).attention, view(false).subtitle], ['idle', '', '', '']);
  assert.match(view(true).contextValue, / unread$/, 'offers Mark as Read');
});

test('V10 go to the next session needing you: waiting first, then unread, wrapping', async (t) => {
  const row = (name: string, state = '') => ({ name, managed: true, agent: 'claude', cwd: '/w', agentSessionId: '', origin: 'vscode', state, note: '', topic: '', attachedClients: 0, live: true, hooks: 'none' as const });
  const rows = [row('a'), row('b', 'waiting'), row('c'), row('d', 'waiting')];
  assert.equal(nextAttention(rows, new Set(['c']), undefined), 'b');
  assert.equal(nextAttention(rows, new Set(['c']), 'b'), 'd');
  assert.equal(nextAttention(rows, new Set(['c']), 'd'), 'c');
  assert.equal(nextAttention(rows, new Set(['c']), 'c'), 'b');
  assert.equal(nextAttention([row('a')], new Set(), undefined), undefined);

  const { sb, host, controller } = setup(t);
  sb.cli('new', 'kimi', '--cwd', sb.makeDir('x'));
  sb.cli('stamp', '--session', 'x', 'state=waiting', 'note=bell');
  assert.equal(await controller.showNextAttention(), 'x');
  assert.deepEqual(host.terminals.map((x) => x.session), ['x']);
  assert.equal(sb.tmux('display-message', '-p', '-t', '=x:', '#{@berth_state}').trim(), '', 'showing it answers the bell');
});



test('V13 folders are placed relative to the workspace; New Session lists agents in the configured order', () => {
  assert.equal(placeOf('/ws', ['/ws/']), 'workspace');
  assert.equal(placeOf('/ws/projects/x', ['/ws']), 'inside');
  assert.equal(placeOf('/wsx', ['/ws']), 'outside', 'a shared prefix is not containment');
  const row = (name: string, cwd: string) => ({ name, managed: true, agent: 'claude', cwd, agentSessionId: 'c', origin: 'vscode', state: '', note: '', topic: '', attachedClients: 0, live: true, hooks: 'installed' as const });
  const tree = buildTree([row('o', '/elsewhere'), row('i', '/ws/sub'), row('w', '/ws')], { here: new Set(), unread: new Set(), branch: () => '', workspaceFolders: ['/ws'] });
  assert.deepEqual(tree.groups.map((g) => [g.cwd, g.place]), [['/ws', 'workspace'], ['/ws/sub', 'inside'], ['/elsewhere', 'outside']]);
  const saved = buildTree([row('o', '/elsewhere'), row('i', '/ws/sub'), row('w', '/ws')], { here: new Set(), unread: new Set(), branch: () => '', workspaceFolders: ['/ws'], groupOrder: ['/elsewhere', '/ws', '/ws/sub'] });
  assert.deepEqual(saved.groups.map((g) => g.cwd), ['/ws', '/elsewhere', '/ws/sub'], "this window's folder leads whatever order is saved");
  const empty = buildTree([row('o', '/elsewhere'), row('w', '/ws')], { here: new Set(), unread: new Set(), branch: () => '', workspaceFolders: [] });
  assert.deepEqual(empty.groups.map((g) => g.place), ['inside', 'inside'], 'a window with no folder leads with none and dims none');

  const agents = ['claude', 'codex', 'antigravity', 'shell'].map((id) => ({ id }));
  assert.deepEqual(orderAgents(agents, ['shell', 'codex', 'nope']).map((a) => a.id), ['shell', 'codex', 'claude', 'antigravity']);
  assert.deepEqual(orderAgents(agents, []).map((a) => a.id), ['claude', 'codex', 'antigravity', 'shell']);
});

test('V1 shell details do not claim a missing agent session', () => {
  const base = { name: 'terminal', managed: true, agent: 'shell', cwd: '/workspace', agentSessionId: '', origin: 'vscode', state: '', note: '', topic: '', attachedClients: 1, live: true, hooks: 'none' as const };
  const details = (agent: string, live = true) => buildTree([{ ...base, agent, live }], { here: new Set(), unread: new Set(), branch: () => '' }).groups[0].rows[0].hover;
  assert.equal(details('shell').some(line => line.text.includes('Agent session not bound')), false);
  assert.equal(details('codex').some(line => line.text.includes('Agent session not bound')), false);
  assert.equal(details('codex', false).some(line => line.text.includes('Agent session not bound')), true);
});


test('V2 natural session order survives snapshot/live interleaving and unmanaged rows', () => {
  const names = ['job-13', 'job-2', 'job', 'job-10', 'job-3'];
  const rows = names.map((name, index) => ({ name, managed: true, agent: 'shell', cwd: '/project', agentSessionId: '', origin: 'vscode', state: '', note: '', topic: '', attachedClients: 0, live: index % 2 === 0, hooks: 'none' as const }));
  const input = { here: new Set<string>(), unread: new Set<string>(), branch: () => '' };
  const expected = ['job', 'job-2', 'job-3', 'job-10', 'job-13'];
  for (const source of [rows, [...rows].reverse()]) {
    assert.deepEqual(buildTree(source, input).groups[0].rows.map(row => row.name), expected);
    assert.deepEqual(buildTree(source.map(row => ({ ...row, managed: false })), input).unmanaged.map(row => row.name), expected);
  }
  assert.deepEqual(rows.map(row => row.name), names, 'does not reorder source data');
});

test('V16 rows list the most recently active first: the last recorded message, ties by name', () => {
  const at = (minutes: number) => new Date(Date.UTC(2026, 10, 17, 12, minutes)).toISOString();
  const row = (name: string, extra: object = {}) => ({ name, managed: true, agent: 'claude', cwd: '/p', agentSessionId: '', origin: 'vscode', state: '', note: '', topic: '', attachedClients: 0, live: true, hooks: 'none' as const, ...extra });
  const rows = [
    row('job-10', { lastActivity: at(5) }),
    row('job-2', { lastActivity: at(1), state: 'done', activityTiming: { state: 'done', stateSince: at(9) } }),
    row('job-3', { lastActivity: at(7) }),
    row('stopped', { live: false }),
    row('job', { lastActivity: at(5) }),
  ];
  const input = { here: new Set<string>(), unread: new Set<string>(), branch: () => '' };
  assert.deepEqual(buildTree(rows, input).groups[0].rows.map((r) => r.name), ['job-2', 'job-3', 'job', 'job-10', 'stopped']);
  assert.deepEqual(buildTree(rows.map((r) => ({ ...r, managed: false })), input).unmanaged.map((r) => r.name), ['job-2', 'job-3', 'job', 'job-10', 'stopped']);
  const waiting = [row('job-2', { state: 'waiting', lastActivity: at(1) }), row('job-13', { state: 'waiting', lastActivity: at(8) })];
  assert.equal(nextAttention(waiting, new Set()), 'job-13', 'attention navigation follows the same order');
});

test('V16 pinned sessions form their own section above the folders, name their folder and carry the Unpin menu', () => {
  const at = (minutes: number) => new Date(Date.UTC(2026, 10, 17, 12, minutes)).toISOString();
  const row = (name: string, minutes: number) => ({ name, managed: true, agent: 'claude', cwd: '/p', agentSessionId: '', origin: 'vscode', state: '', note: '', topic: '', attachedClients: 0, live: true, hooks: 'none' as const, lastActivity: at(minutes) });
  const rows = [row('fresh', 9), row('old-pin', 1), row('newer-pin', 3), row('mid', 5)];
  const tree = buildTree(rows, { here: new Set(), unread: new Set(), branch: () => '', pinned: new Set(['old-pin', 'newer-pin']) });
  assert.deepEqual(tree.pinned.map((r) => r.name), ['newer-pin', 'old-pin'], 'most recent first');
  assert.deepEqual(tree.pinned.map((r) => r.folder), ['p', 'p'], 'a pinned row names its folder');
  assert.deepEqual(tree.groups[0].rows.map((r) => r.name), ['fresh', 'mid'], 'pinned sessions leave their folder list');
  assert.match(tree.pinned[0].contextValue, / pinned\b/);
  assert.doesNotMatch(tree.groups[0].rows[0].contextValue, / pinned\b/);
  const all = buildTree(rows, { here: new Set(), unread: new Set(), branch: () => '', pinned: new Set(rows.map((r) => r.name)) });
  assert.deepEqual(all.groups, [], 'a folder whose sessions are all pinned has no group');
});

test('V17 several workspace folders: the first is home, each family shares a letter tile, families list together', () => {
  const row = (name: string, cwd: string) => ({ name, managed: true, agent: 'claude', cwd, agentSessionId: '', origin: 'vscode', state: '', note: '', topic: '', attachedClients: 0, live: true, hooks: 'none' as const });
  const rows = [row('a', '/w/app'), row('b', '/w/app/api'), row('c', '/w/art'), row('d', '/w/art/img'), row('e', '/w/tools'), row('f', '/elsewhere')];
  const input = { here: new Set<string>(), unread: new Set<string>(), branch: () => '' };
  const tree = buildTree(rows, { ...input, workspaceFolders: ['/w/app', '/w/art', '/w/tools'] });
  assert.deepEqual(tree.groups.map((g) => [g.cwd, g.place]), [
    ['/w/app', 'workspace'], ['/w/app/api', 'inside'], ['/w/art', 'root'], ['/w/art/img', 'inside'], ['/w/tools', 'root'], ['/elsewhere', 'outside']]);
  const family = (cwd: string) => tree.groups.find((g) => g.cwd === cwd)!.family;
  assert.deepEqual([family('/w/app')!.letters, family('/w/art')!.letters, family('/w/tools')!.letters], ['Ap', 'Ar', 'T'], 'a shared first letter takes two');
  assert.deepEqual({ ...family('/w/art/img'), root: undefined }, { ...family('/w/art'), root: undefined }, 'a folder inside shares its workspace folder\'s tile');
  assert.equal(family('/w/art/img')!.root, false);
  assert.equal(family('/w/art')!.root, true);
  assert.equal(new Set(['/w/app', '/w/art', '/w/tools'].map((cwd) => family(cwd)!.colour)).size, 3, 'colours differ while the palette lasts');
  assert.equal(family('/elsewhere'), undefined);
  assert.match(tree.groups[3].hover.map((line) => line.text).join('\n'), /Inside workspace folder art/);
  const one = buildTree(rows, { ...input, workspaceFolders: ['/w/app'] });
  assert.ok(one.groups.every((g) => !g.family), 'one workspace folder needs no tiles');
});

test('V16 pins persist through the host and follow a rename; Mark as Unread returns a session to attention', async (t) => {
  const { sb, host, controller } = setup(t);
  const dir = sb.makeDir('p');
  sb.cli('new', 'claude', '--cwd', dir, '--name', 'keep');
  sb.cli('new', 'claude', '--cwd', dir, '--name', 'other');
  controller.refresh();
  controller.pin('keep');
  assert.deepEqual([...host.pins], ['keep']);
  assert.deepEqual(controller.tree().pinned.map((r) => r.name), ['keep']);
  await controller.rename('keep', 'kept');
  assert.deepEqual([...host.pins], ['kept']);
  // Behind the release switch a pin is kept under the session ID as well (spec §4.4).
  sb.env.BERTH_UNIFIED_NAMES = '1';
  const keyedHost = new FakeHost();
  const keyed = { host: keyedHost, controller: new Controller(sb.ctx(), keyedHost) };
  keyed.controller.refresh();
  keyed.controller.pin('other');
  assert.equal(keyed.host.pins.size, 2, 'the name and the identity');
  sb.tmux('rename-session', '-t', '=other:', 'moved');
  keyed.controller.refresh();
  assert.deepEqual(keyed.controller.tree().pinned.map((r) => r.name), ['moved'], 'the pin outlasts a rename without any migration');
  sb.tmux('rename-session', '-t', '=moved:', 'other');
  keyed.controller.refresh();
  keyed.controller.unpin('other');
  assert.equal(keyed.host.pins.size, 0);
  sb.env.BERTH_UNIFIED_NAMES = '0';

  // The core renames a session to follow its agent session name (spec §4.2.1).
  sb.tmux('rename-session', '-t', '=kept:', 'titled');
  controller.refresh();
  assert.deepEqual([...host.pins], ['titled'], 'a pin follows a rename made outside this window');
  sb.tmux('rename-session', '-t', '=titled:', 'kept');
  controller.refresh();
  controller.unpin('kept');
  assert.deepEqual([...host.pins], []);

  const other = () => controller.tree().groups[0].rows.find((r) => r.name === 'other');
  assert.equal(other()?.attention, '');
  controller.markUnread('other');
  assert.equal(other()?.attention, 'unread');
  assert.ok(controller.unread.has('other'), 'attention navigation reads the same set');
});

test('V16 a reminder marks its session unread and notifies once when due, follows a rename and is dropped with the session', async (t) => {
  const { sb, host, controller } = setup(t);
  const dir = sb.makeDir('p');
  sb.cli('new', 'claude', '--cwd', dir, '--name', 'later');
  sb.cli('new', 'claude', '--cwd', dir, '--name', 'gone');
  controller.refresh();
  const now = Date.UTC(2026, 10, 18, 12, 0);
  controller.remind('later', now + 60_000);
  controller.remind('gone', now + 60_000);
  const later = () => controller.tree().groups[0].rows.find((r) => r.name === 'later');
  assert.equal(later()?.reminder, new Date(now + 60_000).toISOString());
  assert.match(later()?.contextValue ?? '', / reminder\b/);
  assert.ok(later()?.hover.some((l) => l.icon === 'clock'), 'the hover states the reminder');

  controller.fireDueReminders(now);
  assert.equal(host.notified.length, 0, 'not yet due');

  await controller.rename('later', 'later-2');
  assert.deepEqual([...host.reminderTimes.keys()].sort(), ['gone', 'later-2']);
  sb.tmux('kill-session', '-t', '=gone');
  sb.cli('forget', 'gone');
  controller.refresh();
  assert.deepEqual([...host.reminderTimes.keys()], ['later-2'], 'a session no longer listed drops its reminder');

  controller.fireDueReminders(now + 60_000);
  assert.deepEqual(host.notified, [{ name: 'later-2', label: 'later-2', state: 'reminder', note: '' }]);
  assert.ok(controller.unread.has('later-2'));
  assert.equal(host.reminderTimes.size, 0);
  controller.fireDueReminders(now + 120_000);
  assert.equal(host.notified.length, 1, 'fires once');

  controller.remind('later-2', now + 600_000);
  controller.cancelReminder('later-2');
  assert.equal(host.reminderTimes.size, 0);
});

test('V16 Remind Me Later offers 30 minutes, 1 hour, 3 hours and tomorrow at 9:00', () => {
  const now = new Date(2026, 10, 18, 22, 15);
  assert.deepEqual(reminderChoices(now).map((c) => [c.label, new Date(c.at).toString()]), [
    ['In 30 minutes', new Date(2026, 10, 18, 22, 45).toString()],
    ['In 1 hour', new Date(2026, 10, 18, 23, 15).toString()],
    ['In 3 hours', new Date(2026, 10, 19, 1, 15).toString()],
    ['Tomorrow at 9:00', new Date(2026, 10, 19, 9, 0).toString()],
  ]);
});

test('V16 a session whose hooks stopped reporting says so in its details', () => {
  const row = { name: 'old', managed: true, agent: 'claude', cwd: '/p', agentSessionId: 'c', origin: 'vscode', state: 'done', note: '', topic: '', attachedClients: 0, live: true, hooks: 'installed' as const, hooksSilent: true };
  const hover = buildTree([row], { here: new Set(), unread: new Set(), branch: () => '' }).groups[0].rows[0].hover;
  assert.ok(hover.some((l) => l.kind === 'warning' && /hooks are not reporting/.test(l.text) && /Restart it/.test(l.text)));
});

test('V1 Berth sessions sharing one agent session both warn; the keeper says it keeps it', () => {
  const base = { managed: true, agent: 'claude', cwd: '/p', agentSessionId: 'x', origin: 'vscode', state: '', note: '', topic: '', attachedClients: 0, live: true, hooks: 'installed' as const };
  const rows = [
    { ...base, name: 'keeper', sharedWith: ['other'] },
    { ...base, name: 'other', sharedWith: ['keeper'], bindingIssue: 'This agent session is also open in keeper, which keeps it. Two processes writing one agent session can lose messages: close one, or branch in one of them.' },
  ];
  const views = buildTree(rows, { here: new Set(), unread: new Set(), branch: () => '' }).groups[0].rows;
  const warning = (name: string) => views.find((r) => r.name === name)!.hover.find((l) => l.kind === 'warning')?.text ?? '';
  assert.match(warning('keeper'), /also open in other/);
  assert.match(warning('keeper'), /keeps it for recovery/);
  assert.match(warning('other'), /also open in keeper, which keeps it/);
  assert.deepEqual(views.map((r) => r.sharedWith), [['other'], ['keeper']]);
});

test('V16 Find a Session lists sessions in the sidebar order', () => {
  const at = (minutes: number) => new Date(Date.UTC(2026, 10, 17, 12, minutes)).toISOString();
  const row = (name: string, extra: object) => ({ name, managed: true, agent: 'claude', cwd: '/p', agentSessionId: '', origin: 'vscode', state: '', note: '', topic: '', attachedClients: 0, live: true, hooks: 'none' as const, ...extra });
  const choices = sessionChoices([row('job-2', { lastActivity: at(1) }), row('job-10', { lastActivity: at(8) }), row('stopped', { live: false })]);
  assert.deepEqual(choices.map((c) => c.session), ['job-10', 'job-2', 'stopped']);
});

test('V10 attention navigation uses natural numbers within each priority', () => {
  const rows = ['job-13', 'job-2', 'job-3', 'job-10'].map(name => ({ name, managed: true, agent: 'shell', cwd: '/project', agentSessionId: '', origin: 'vscode', state: name === 'job-2' || name === 'job-13' ? 'waiting' : '', note: '', topic: '', attachedClients: 0, live: true, hooks: 'none' as const }));
  const unread = new Set(['job-3', 'job-10']);
  assert.equal(nextAttention(rows, unread), 'job-2');
  assert.equal(nextAttention(rows, unread, 'job-2'), 'job-13');
  assert.equal(nextAttention(rows, unread, 'job-13'), 'job-3');
  assert.equal(nextAttention(rows, unread, 'job-3'), 'job-10');
  assert.equal(nextAttention(rows, unread, 'job-10'), 'job-2');
});


test('Failed main and side opens preserve unread and origin', async (t) => {
  const { sb, controller, host } = setup(t);
  sb.cli('new', 'claude', '--cwd', sb.makeDir('project'), '--name', 'target', '--origin', 'iterm2');
  controller.unread.add('target');
  host.openTerminal = () => { throw new Error('host refused'); };
  await assert.rejects(controller.show('target'), /host refused/);
  assert.equal(controller.unread.has('target'), true);
  assert.equal(sb.ctx().tmux.listSessions()[0].meta.origin, 'iterm2');
  await assert.rejects(controller.openToSide('target'), /host refused/);
  assert.equal(controller.unread.has('target'), true);
  assert.equal(sb.ctx().tmux.listSessions()[0].meta.origin, 'iterm2');
});

test('Rename updates snapshot, host references and unread; collision preserves both', async (t) => {
  const { sb, controller, host } = setup(t);
  sb.cli('new', 'shell', '--cwd', sb.makeDir('project'), '--name', 'before');
  await controller.show('before');
  await controller.openToSide('before');
  controller.unread.add('before');
  await controller.rename('before', 'after');
  assert.deepEqual([...host.sessionsHere()], ['after']);
  assert.deepEqual([...controller.unread], ['after']);
  assert.deepEqual(sb.ctx().store.newest()?.sessions.map((s) => s.name), ['after']);
  sb.cli('new', 'shell', '--cwd', sb.makeDir('other'), '--name', 'occupied');
  await assert.rejects(controller.rename('after', 'occupied'), /already exists/);
  assert.equal(sb.ctx().tmux.hasSession('after'), true);
  assert.equal(sb.ctx().tmux.hasSession('occupied'), true);
});

test('Startup uses the same natural order as the session list', async (t) => {
  const { sb, controller } = setup(t);
  for (const name of ['job-13', 'job-2']) {
    sb.cli('new', 'shell', '--cwd', sb.makeDir(name), '--name', name, '--origin', 'vscode');
    sb.cli('stamp', '--session', name, 'ownerWorkspace=test-workspace');
  }
  assert.equal(await controller.startup(), 'job-2');
});


test('Startup preserves a live native-restored terminal without assuming ownership', async (t) => {
  const { sb, controller, host } = setup(t);
  sb.cli('new', 'shell', '--cwd', sb.makeDir('detached'), '--name', 'detached', '--origin', 'vscode');
  sb.cli('stamp', '--session', 'detached', 'ownerWorkspace=test-workspace');
  host.sessionsHere = () => new Set(['native-restored']);
  assert.equal(host.main, undefined);
  assert.equal(await controller.startup(), undefined);
  assert.deepEqual(host.terminals, []);
  assert.equal(host.main, undefined);
});

test('Pending attachment leaves state unchanged until the host acknowledges', async (t) => {
  const { sb, controller, host } = setup(t);
  sb.cli('new', 'shell', '--cwd', sb.makeDir('pending'), '--name', 'pending', '--origin', 'iterm2');
  controller.unread.add('pending');
  let acknowledge!: () => void;
  host.openTerminal = () => new Promise<void>((resolve) => { acknowledge = resolve; });
  const opened = controller.show('pending');
  await waitFor(() => acknowledge, 'open request');
  assert.equal(controller.unread.has('pending'), true);
  assert.equal(sb.ctx().tmux.listSessions()[0].meta.origin, 'iterm2');
  acknowledge();
  await opened;
  assert.equal(controller.unread.has('pending'), false);
  assert.equal(sb.ctx().tmux.listSessions()[0].meta.origin, 'vscode');
});

test('Rename rolls back tmux and preserves host references on snapshot write failure', async (t) => {
  const { sb, host } = setup(t);
  sb.cli('new', 'shell', '--cwd', sb.makeDir('rollback'), '--name', 'before');
  const ctx = sb.ctx();
  ctx.store.write = () => { throw new Error('disk unavailable'); };
  const controller = new Controller(ctx, host);
  host.main = 'before';
  controller.unread.add('before');
  await assert.rejects(controller.rename('before', 'after'), /disk unavailable/);
  assert.equal(ctx.tmux.hasSession('before'), true);
  assert.equal(ctx.tmux.hasSession('after'), false);
  assert.deepEqual([...host.sessionsHere()], ['before']);
  assert.deepEqual([...controller.unread], ['before']);
});




test('Search choices preserve exact identity and natural order at 5, 20 and 100 sessions', () => {
  for (const size of [5, 20, 100]) {
    const rows = Array.from({ length: size }, (_, i) => ({ name: `job-${size - i}`, agent: 'codex', managed: true, cwd: `/workspace/project-${i}`, agentSessionId: `id-${i}`, agentSessionName: 'Shared title', origin: 'none', state: '', note: '', topic: '', live: i % 2 === 0, attachedClients: 0, hooks: 'installed' as const }));
    const choices = sessionChoices(rows);
    assert.equal(choices.length, size);
    assert.equal(choices[0].session, 'job-1');
    assert.equal(choices.at(-1)?.session, `job-${size}`);
    for (const choice of choices) {
      const source = rows.find((row) => row.name === choice.session)!;
      assert.ok(choice.detail.includes(source.cwd));
      assert.ok(choice.detail.includes('Shared title'));
      assert.ok(choice.description.includes(source.live ? 'Running' : 'Stopped'));
    }
  }
});

test('Startup keeps the sessions stamped with a key this workspace had before, and moves them to its key', async (t) => {
  const { sb, host, controller } = setup(t);
  sb.cli('new', 'shell', '--cwd', sb.makeDir('earlier'), '--origin', 'vscode', '--name', 'earlier');
  sb.cli('stamp', '--session', 'earlier', 'ownerWorkspace=former-key');
  (host as Host).formerWorkspaces = () => ['former-key'];
  assert.equal(await controller.startup(), 'earlier');
  assert.equal(sb.ctx().tmux.listSessions().find((row) => row.name === 'earlier')?.meta.ownerWorkspace, 'test-workspace');
});

test('Startup does not adopt legacy or another workspace ownership', async (t) => {
  const { sb, controller } = setup(t);
  for (const name of ['legacy', 'foreign']) sb.cli('new', 'shell', '--cwd', sb.makeDir(name), '--origin', 'vscode');
  sb.cli('stamp', '--session', 'foreign', 'ownerWorkspace=other-workspace');
  assert.equal(await controller.startup(), undefined);
});


test('External rename is reflected in the recovery snapshot on refresh', (t) => {
  const { sb, controller } = setup(t);
  sb.cli('new', 'shell', '--cwd', sb.makeDir('external'), '--name', 'before');
  controller.refresh();
  sb.tmux('rename-session', '-t', '=before', 'after');
  controller.refresh();
  assert.deepEqual(sb.ctx().store.newest()?.sessions.map((session) => session.name), ['after']);
});

test('CR7 main selections commit in request order even when the first attachment is delayed', async (t) => {
  const { sb, controller, host } = setup(t);
  const cwd = sb.makeDir('ordered');
  sb.cli('new', 'shell', '--cwd', cwd, '--name', 'first');
  sb.cli('new', 'shell', '--cwd', cwd, '--name', 'second');
  let release!: () => void;
  let started!: () => void;
  const entered = new Promise<void>((resolve) => { started = resolve; });
  const gate = new Promise<void>((resolve) => { release = resolve; });
  const original = host.openTerminal.bind(host);
  const calls: string[] = [];
  host.openTerminal = async (name, argv, role, path) => {
    calls.push(name);
    if (name === 'first') { started(); await gate; }
    original(name, argv, role, path);
  };
  const first = controller.show('first');
  await entered;
  const second = controller.show('second');
  assert.deepEqual(calls, ['first']);
  release();
  await Promise.all([first, second]);
  assert.deepEqual(calls, ['first', 'second']);
  assert.equal(host.main, 'second');
});

test('CR7 a rejected main attachment does not cancel the next selection', async (t) => {
  const { sb, controller, host } = setup(t);
  const cwd = sb.makeDir('ordered');
  for (const name of ['first', 'second']) sb.cli('new', 'shell', '--cwd', cwd, '--name', name);
  const original = host.openTerminal.bind(host);
  host.openTerminal = async (name, argv, role, path) => {
    if (name === 'first') throw new Error('injected attachment failure');
    original(name, argv, role, path);
  };
  const first = assert.rejects(controller.show('first'), /injected attachment failure/);
  const second = controller.show('second');
  await Promise.all([first, second]);
  assert.equal(host.main, 'second');
});

test('CR7 detach waits for a pending main open without disposing cached terminals', async (t) => {
  const { sb, controller, host } = setup(t);
  sb.cli('new', 'shell', '--cwd', sb.makeDir('ordered'), '--name', 'first');
  let release!: () => void;
  let started!: () => void;
  const entered = new Promise<void>((resolve) => { started = resolve; });
  const gate = new Promise<void>((resolve) => { release = resolve; });
  const original = host.openTerminal.bind(host);
  host.openTerminal = async (...args) => { started(); await gate; original(...args); };
  const open = controller.show('first');
  await entered;
  const detach = controller.detach('first');
  release();
  await Promise.all([open, detach]);
  assert.equal(host.main, 'first', 'fake terminal remains until its actual process exits');
});


test('CR14 stale host references cannot dispose a client switched to another session', async (t) => {
  const { sb, host, controller } = setup(t);
  for (const name of ['a', 'b']) {
    sb.cli('new', 'shell', '--cwd', sb.makeDir(name), '--name', name);
    // script's /dev/null input sends EOF; this case tests clients, not shell exit.
    sb.tmux('respawn-pane', '-k', '-t', `=${name}:`, 'sleep 3600');
  }
  await controller.show('a');
  const client = attachPty(sb.socket, 'a');
  t.after(() => client.kill());
  const pid = await waitFor(() => Number(sb.tmux('list-clients', '-t', '=a', '-F', '#{client_pid}').trim()) || undefined, 'attached');
  host.mainPid = pid;
  const tty = sb.tmux('list-clients', '-t', '=a', '-F', '#{client_tty}').trim();
  sb.tmux('switch-client', '-c', tty, '-t', '=b');
  host.closeTerminals = () => { assert.fail('cached session labels must not dispose terminals'); };
  await controller.detach('a');
  assert.equal(sb.tmux('list-clients', '-F', '#{client_pid} #{session_name}').trim(), `${pid} b`);
  await controller.kill('a');
  assert.equal(sb.tmux('list-clients', '-F', '#{client_pid} #{session_name}').trim(), `${pid} b`);
  assert.equal(sb.ctx().tmux.hasSession('b'), true);
});

test('CR52 main and side attachment present fresh state after bell acknowledgement and delayed completion', async (t) => {
  const { readFileSync } = await import('node:fs');
  for (const side of [false, true]) for (const bell of [false, true]) {
    const sb = sandbox(t), ctx = sb.ctx(), host = new FakeHost();
    const controller = new Controller(ctx, host), name = 'activity';
    sb.cli('new', 'shell', '--cwd', sb.makeDir('repo'), '--name', name);
    ctx.tmux.setMeta(name, { state: bell ? 'waiting' : 'working', note: bell ? 'bell' : '' });
    controller.refresh();
    const output = join(sb.makeDir('output'), 'terminal'); writeFileSync(output, '');
    const run = ctx.tmux.run.bind(ctx.tmux);
    ctx.tmux.run = (args, ...rest) => args[0] === 'list-clients' && args.includes('-t')
      ? { ok: true, stdout: `${output}~xterm-256color\n`, stderr: '' } : run(args, ...rest);
    const open = host.openTerminal.bind(host);
    host.openTerminal = (...args) => {
      if (!bell) ctx.tmux.setMeta(name, { state: 'done' });
      open(...args);
    };
    if (side) await controller.openToSide(name); else await controller.show(name);
    const bytes = readFileSync(output, 'utf8');
    assert.ok(bytes.includes('\x1b]9;4;0;0'));
    assert.equal(bytes.includes('\x1b]9;4;4;0'), false);
    assert.equal(bytes.includes('\x1b]9;4;3;0'), false);
    assert.equal(ctx.tmux.listSessions()[0].meta.state ?? '', bell ? '' : 'done');
  }
});

test('CR53 failed launch and wrong terminal observations cannot adopt an unrelated session', async (t) => {
  const { sb, host, controller } = setup(t);
  const open = host.openTerminal.bind(host);
  host.openTerminal = () => { throw new Error('launcher failed'); };
  await assert.rejects(controller.newSession('codex', sb.makeDir('repo'), 'fixture'), /launcher failed/);
  sb.tmux('new-session', '-d', '-s', 'unrelated', 'sleep 3600');
  assert.equal(await controller.settleLaunch('unrelated', process.pid), false);
  host.openTerminal = open;
  await controller.newSession('codex', sb.makeDir('repo2'), 'fixture');
  assert.equal(await controller.settleLaunch('unrelated', process.pid + 1), false);
  assert.equal(sb.ctx().tmux.listSessions()[0].meta.agent, undefined);
  await controller.detach('unrelated');
  assert.equal(await controller.settleLaunch('unrelated', process.pid), false);
});

test('CR53 queued launcher failure clears the first intent without stealing its selected agent', async (t) => {
  const { sb, host, controller } = setup(t);
  let release!: () => void;
  const gate = new Promise<void>((resolve) => { release = resolve; });
  let count = 0;
  host.openTerminal = async (_session, _argv, _role) => {
    count++;
    if (count === 1) { await gate; host.main = ''; host.mainPid = process.pid; }
    else throw new Error('second launch failed');
  };
  const first = controller.newSession('codex', sb.makeDir('one'), 'fixture');
  const second = controller.newSession('kimi', sb.makeDir('two'), 'fixture');
  const rejected = assert.rejects(second, /second launch failed/);
  release(); await first; await rejected;
  sb.tmux('new-session', '-d', '-s', 'after-failure', 'sleep 3600');
  assert.equal(await controller.settleLaunch('after-failure', process.pid), false);
  assert.equal(sb.ctx().tmux.listSessions()[0].meta.agent, undefined);
});

for (const role of ['main', 'side'] as const) {
  for (const managedBefore of [false, true]) {
    test(`attachment ${role} uses live management after cached ${managedBefore ? 'managed' : 'unmanaged'} inventory`, async (t) => {
      const { sb, controller } = setup(t);
      sb.tmux('new-session', '-d', '-s', 'changed', 'sleep 3600');
      if (managedBefore) sb.tmux('set-option', '-t', '=changed:', '@berth_agent', 'shell');
      controller.refresh();
      if (managedBefore) sb.tmux('set-option', '-u', '-t', '=changed:', '@berth_agent');
      else sb.tmux('set-option', '-t', '=changed:', '@berth_agent', 'shell');
      if (role === 'main') await controller.show('changed');
      else await controller.openToSide('changed');
      assert.equal(sb.tmux('display-message', '-p', '-t', '=changed:', '#{@berth_origin}').trim(), managedBefore ? '' : 'vscode');
      assert.equal(sb.tmux('display-message', '-p', '-t', '=changed:', '#{@berth_ownerWorkspace}').trim(), managedBefore ? '' : 'test-workspace');
    });
  }
}

test('main attachment preserves externally supplied session names through the client transport', async (t) => {
  const { sb, host, controller } = setup(t);
  const ctx = sb.ctx();
  ctx.tmux.newSession(' external name~=value ', sb.makeDir('external'), 'sleep 3600');
  const name = ctx.tmux.listSessions()[0].name;
  const [bin, ...args] = sb.ctx().tmux.attachArgv(name);
  const client = spawn(bin, ['-C', ...args], { env: sb.ctx().env, stdio: ['pipe', 'ignore', 'ignore'] });
  t.after(() => client.kill());
  await waitFor(() => sb.tmux('list-clients', '-F', '#{client_pid}').trim() === String(client.pid), 'control client attached');
  host.main = name;
  host.mainPid = client.pid;
  assert.deepEqual(await controller.mainAttachment(), { session: name, terminalPid: client.pid });
});


test('binding risks and current terminal are independent of window membership', () => {
  const base = { managed: true, agent: 'claude', cwd: '/w', agentSessionId: 'original', origin: 'vscode', state: 'working', note: '', topic: '', attachedClients: 1, live: true, hooks: 'installed' as const, bindingIssue: 'No process identity recorded.' };
  const rows = [20, 30].map(pid => ({ ...base, name: `job-${pid}`, connections: [{ pid, ancestors: [pid], terminal: 'tty', application: 'VS Code' }] }));
  const input = { here: new Set<string>(), terminalPids: new Set([20, 30]), activeTerminalPid: 20, unread: new Set<string>(), branch: () => '' };
  const views = buildTree(rows, input).groups[0].rows;
  assert.deepEqual(views.map(row => row.active), [true, false]);
  for (const row of views) {
    assert.equal(row.details, 'VS Code · This window');
    assert.ok(!row.hover.some(line => line.checkRecoveryFor || line.text.includes('No process identity recorded')));
    assert.equal(row.icon, 'working');
  }
  assert.equal(buildTree([{ ...rows[0], live: false }], input).groups[0].rows[0].details, 'stopped');
  assert.ok(buildTree(rows, { ...input, activeTerminalPid: undefined }).groups[0].rows.every(row => !row.active));
  const shell = { ...rows[0], managed: false, agent: '', state: '', hooks: 'none' as const };
  assert.equal(buildTree([shell], input).unmanaged[0].active, true, 'unmanaged shell is still the active terminal');
  assert.equal(buildTree([shell], { ...input, activeTerminalPid: undefined }).unmanaged[0].active, false);
  assert.equal(buildTree([{ ...shell, managed: true, agent: 'shell' }], input).groups[0].rows[0].active, true);
  assert.equal(buildTree([{ ...shell, managed: true, agent: 'claude' }], input).groups[0].rows[0].active, true);
});

for (const agent of ['claude', 'codex']) {
  test(`stable navigation: ${agent} external attachment opens directly and preserves external client`, async t => {
    const { sb, host, controller } = setup(t);
    sb.cli('new', agent, '--cwd', sb.makeDir('external'));
    const client = attachPty(sb.socket, 'external');
    t.after(() => client.kill());
    const original = await waitFor(() => sb.tmux('list-clients', '-t', '=external', '-F', '#{client_pid}').trim(), 'external attached');
    controller.unread.add('external');
    await controller.show('external');
    assert.equal(host.main, 'external');
    assert.equal(host.terminals.length, 1);
    assert.equal(controller.unread.has('external'), false);
    assert.equal(sb.tmux('list-clients', '-t', '=external', '-F', '#{client_pid}').trim(), original);
    await controller.show('external');
    assert.equal(host.terminals.length, 1);
  });
}

for (const attached of [false, true]) test(`stable navigation: pending terminal identity with target attached=${attached}`, async t => {
  const { sb, host } = setup(t);
  sb.cli('new', 'codex', '--cwd', sb.makeDir('pending'));
  if (attached) {
    const client = attachPty(sb.socket, 'pending');
    t.after(() => client.kill());
    await waitFor(() => sb.tmux('list-clients', '-t', '=pending', '-F', '#{client_pid}').trim(), 'target attachment');
  }
  const controller = new Controller(sb.ctx(), Object.assign(host, { terminalPidsReady: () => false }));
  if (attached) await assert.rejects(controller.show('pending'), /identification is still in progress/);
  else await controller.show('pending');
  assert.equal(host.terminals.length, attached ? 0 : 1);
});

for (const agent of ['claude', 'codex']) {
  test(`Editor navigation: ${agent} local user terminal routes through the host Editor handoff`, async t => {
    const { sb, host, controller } = setup(t);
    sb.cli('new', agent, '--cwd', sb.makeDir('panel'));
    const client = attachPty(sb.socket, 'panel');
    t.after(() => client.kill());
    const pid = await waitFor(() => Number(sb.tmux('list-clients', '-t', '=panel', '-F', '#{client_pid}').trim()) || undefined, 'panel attached');
    host.localPids = new Set([pid]);
    await controller.show('panel');
    assert.deepEqual(host.terminals.map(terminal => [terminal.session, terminal.role]), [['panel', 'main']]);
    assert.equal(sb.tmux('list-clients', '-t', '=panel', '-F', '#{client_pid}').trim(), String(pid), 'fake host does not execute the native terminal handoff');
    await controller.show('panel');
    assert.equal(host.terminals.length, 1, 'repeat click reuses the Berth view');
    assert.deepEqual(host.shown, ['panel']);
  });
}

test('prepared launch waits for attachment acknowledgement', async t => {
  const { sb, host, controller } = setup(t);
  const plan = await controller.prepareNewSession('codex', sb.makeDir('profile'));
  assert.equal(plan.custom, false);
  assert.ok(sb.ctx().tmux.hasSession(plan.session));
  assert.deepEqual(plan.argv.slice(-3), ['attach-session', '-t', `=${plan.session}`]);
  assert.equal(host.terminals.length, 0, 'preparation does not open a terminal');
  controller.unread.add(plan.session);
  assert.ok(controller.unread.has(plan.session));
  controller.completeNewSession(plan, process.pid);
  assert.equal(controller.unread.has(plan.session), false);
  assert.equal(sb.ctx().tmux.listSessions().find(row => row.name === plan.session)?.meta.ownerWorkspace, 'test-workspace');
});

test('prepared custom launcher uses the same quoting and shell exception', async t => {
  const { sb, controller } = setup(t);
  const cwd = sb.makeDir('folder with spaces');
  const plan = await controller.prepareNewSession('codex', cwd, 'launcher --agent {agent} --cwd {cwd}');
  assert.equal(plan.custom, true);
  assert.equal(plan.session, '');
  assert.ok(plan.argv.at(-1)?.includes(shellQuote(cwd)));
  assert.equal(sb.ctx().tmux.listSessions().length, 0, 'preparing launcher creates no extra tmux session');
  const shell = await controller.prepareNewSession('shell', cwd, 'launcher');
  assert.equal(shell.custom, false);
  assert.ok(sb.ctx().tmux.hasSession(shell.session));
});

test('Editor handoff detaches only the captured local client and keeps the session alive', async t => {
  const { sb } = setup(t);
  sb.cli('new', 'codex', '--cwd', sb.makeDir('handoff'));
  const ctx = sb.ctx();
  const attach = async () => {
    const before = new Set((connections(ctx.tmux).get('handoff') ?? []).map(client => client.pid));
    const child = attachPty(sb.socket, 'handoff');
    t.after(() => child.kill());
    return waitFor(() => (connections(ctx.tmux).get('handoff') ?? []).find(client => !before.has(client.pid)), 'new client attached');
  };
  const source = await attach();
  const external = await attach();
  assert.throws(() => handoffTerminalClients(ctx.tmux, 'handoff', 99000002, [source]));
  assert.equal(connections(ctx.tmux).get('handoff')?.length, 2);
  const destination = await attach();
  handoffTerminalClients(ctx.tmux, 'handoff', destination.pid, [source]);
  await waitFor(() => connections(ctx.tmux).get('handoff')?.length === 2, 'handoff finished');
  assert.deepEqual(new Set(connections(ctx.tmux).get('handoff')?.map(client => client.pid)), new Set([destination.pid, external.pid]));
  assert.equal(ctx.tmux.hasSession('handoff'), true);
  handoffTerminalClients(ctx.tmux, 'handoff', destination.pid, [source]);
  assert.equal(connections(ctx.tmux).get('handoff')?.length, 2, 'retry leaves remaining clients intact');
});

test('reload startup waits for restored terminal identity instead of opening a fallback', async t => {
  const { sb, host } = setup(t);
  const controller = new Controller(sb.ctx(), Object.assign(host, { terminalPidsReady: () => false }));
  assert.equal(await controller.startup(), undefined);
  assert.equal(host.terminals.length, 0);
});

test('Known-session refresh updates membership without clearing sampled activity or replaying notifications', t => {
  const { controller, host } = setup(t);
  const row = { name: 'observed', cwd: '/synthetic', agent: 'shell', managed: true, agentSessionId: '', origin: 'vscode', state: 'working', note: 'current task', topic: '', live: true, hooks: 'none' as const, attachedClients: 0, connections: [] };
  controller.acceptInventory([row], new Map([['/synthetic', 'main']]));
  const before = host.notified.length;
  controller.acceptKnownSessions([{ ...row, state: '', note: '', attachedClients: 1 }, { ...row, name: 'created' }]);
  assert.equal(controller.row('observed')?.state, 'working');
  assert.equal(controller.row('observed')?.note, 'current task');
  assert.equal(controller.row('observed')?.attachedClients, 1);
  assert.equal(controller.row('created')?.live, true);
  assert.equal(host.notified.length, before);
  const tree = controller.acceptKnownSessions([{ ...row, name: 'created' }]);
  assert.equal(tree.groups.flatMap(group => group.rows).some(row => row.name === 'observed'), false);
});

test('Creation snapshots workspace ownership once and completion handles an ownership change', async t => {
  const sb = sandbox(t);
  const ctx = sb.ctx();
  const host = new FakeHost();
  const controller = new Controller(ctx, host);
  const cwd = sb.makeDir('owned-shell');
  const plan = await controller.prepareNewSession('shell', cwd);
  const initial = ctx.store.newest();
  assert.equal(initial?.sessions.find(row => row.name === plan.session)?.ownerWorkspace, 'test-workspace');
  controller.completeNewSession(plan);
  assert.equal(ctx.store.newest()?.dir, initial?.dir, 'unchanged ownership must not take another snapshot');
  assert.equal(controller.row(plan.session)?.ownerWorkspace, 'test-workspace');
  const otherHost = { ...host, ownerWorkspace: () => 'other-workspace', sessionsHere: () => new Set<string>(), notify: () => {}, mainTerminalPid: async () => undefined, openTerminal: () => {}, focusExisting: async () => false };
  const other = new Controller(ctx, otherHost);
  other.completeNewSession(plan);
  assert.equal(ctx.store.newest()?.sessions.find(row => row.name === plan.session)?.ownerWorkspace, 'other-workspace');
});

test('Rename input accepts CJK and explains what tmux refuses while typing', () => {
  assert.equal(sessionNameProblem('api-v2_test'), undefined);
  assert.equal(sessionNameProblem('前端 重构'), undefined);
  assert.equal(sessionNameProblem(''), 'Enter a name.');
  assert.equal(sessionNameProblem('my project.v2'), 'tmux does not allow : or . in session names. For example: my project-v2');
});

test('startup restore waits out a busy state instead of failing', async (t) => {
  const { sb, host, controller } = setup(t);
  sb.cli('new', 'claude', '--cwd', sb.makeDir('gone'), '--origin', 'vscode');
  sb.cli('stamp', '--session', 'gone', 'agentSessionId=conv-gone', 'ownerWorkspace=test-workspace');
  sb.cli('snapshot');
  killServer(sb);
  const holder = spawn(process.execPath, ['--input-type=module', '-e', `
    const { withAsyncLock } = await import(process.argv[1]);
    await withAsyncLock(process.argv[2], async () => { process.stdout.write('held'); await new Promise((r) => setTimeout(r, 4000)); });
  `, import.meta.resolve('@berthdev/berth'), sb.ctx().config.stateDir], { stdio: ['ignore', 'pipe', 'inherit'] });
  t.after(() => holder.kill());
  await new Promise((resolve) => holder.stdout.once('data', resolve));
  assert.equal(await controller.startup(), 'gone');
  assert.deepEqual(host.terminals.map((x) => x.session), ['gone']);
});

test('folder groups follow the saved order; unplaced groups keep their default neighbours', () => {
  const groups = ['/ws', '/ws/sub', '/out/a', '/out/b'].map((cwd) => ({ cwd }));
  assert.deepEqual(applyGroupOrder(groups, []).map((g) => g.cwd), ['/ws', '/ws/sub', '/out/a', '/out/b']);
  assert.deepEqual(applyGroupOrder(groups, ['/out/b', '/ws']).map((g) => g.cwd), ['/out/b', '/ws', '/ws/sub', '/out/a'],
    'a saved order overrides places; unplaced groups follow their default predecessor');
  assert.deepEqual(applyGroupOrder(groups, ['/gone', '/out/a']).map((g) => g.cwd), ['/ws', '/ws/sub', '/out/a', '/out/b']);
  assert.deepEqual(applyGroupOrder(groups, ['/out/b', '/out/a', '/out/b']).map((g) => g.cwd), ['/ws', '/ws/sub', '/out/b', '/out/a'],
    'groups before every placed group stay first; a repeated saved entry counts once');
});

test('a stored folder order that is not a list of paths reads as no order', () => {
  assert.deepEqual(savedGroupOrder(undefined), []);
  assert.deepEqual(savedGroupOrder({ '/a': 1 }), []);
  assert.deepEqual(savedGroupOrder(['/a', 2, null, '/b']), ['/a', '/b']);
});

test('moving a folder group saves the new order and keeps absent groups where they were', () => {
  const shown = ['/a', '/b', '/c'];
  assert.deepEqual(moveGroup(shown, [], '/c', '/a', false), ['/c', '/a', '/b']);
  assert.deepEqual(moveGroup(shown, [], '/a', '/c', true), ['/b', '/c', '/a']);
  assert.deepEqual(moveGroup(shown, ['/a', '/gone', '/b', '/c'], '/c', '/a', false), ['/c', '/a', '/gone', '/b']);
  assert.deepEqual(moveGroup(shown, ['/x'], '/a', '/a', true), ['/x'], 'dropping on itself changes nothing');
  assert.deepEqual(shiftGroup(shown, [], '/b', -1), ['/b', '/a', '/c']);
  assert.deepEqual(shiftGroup(shown, [], '/c', 1), [], 'the last group cannot move down');
});

test('the hover delay follows VS Code until Berth has its own value', () => {
  assert.equal(hoverDelay(undefined, 1500), 1500, 'unset follows workbench.hover.delay');
  assert.equal(hoverDelay(null, 500), 500);
  assert.equal(hoverDelay(800, 1500), 800, 'an explicit Berth value wins');
  assert.equal(hoverDelay(0, 1500), 0);
  assert.equal(hoverDelay(-5, 1500), 1500, 'an invalid value falls back to VS Code');
  assert.equal(hoverDelay(undefined, 'x'), 500, 'an unreadable VS Code value falls back to its non-macOS default');
});

test('V1 every place that names a session uses the label the core computed (spec §4.4)', () => {
  const base = { name: 'proj-3', managed: true, agent: 'claude', cwd: '/workspace', agentSessionId: 'c', origin: 'vscode', state: 'done', note: '', topic: '', attachedClients: 0, live: true, hooks: 'none' as const };
  const titled = { ...base, label: 'the real title', agentSessionName: 'the real title' };
  const hover = (row: typeof base & { label?: string }) => buildTree([row], { here: new Set(), unread: new Set(), branch: () => '' }).groups[0].rows[0].hover.map((line) => line.text);
  assert.equal(hover(titled)[0], 'the real title', 'the label leads');
  assert.equal(hover(titled).some((text) => text.includes('proj-3')), false, 'details do not repeat the Berth session name');
  assert.equal(hover(titled).some((text) => text.startsWith('Agent session:')), false, 'the title is not repeated');
  assert.equal(hover(base)[0], 'proj-3');
  assert.equal(hover(base).some((text) => text.startsWith('Session:')), false);
  assert.deepEqual(sessionChoices([titled]).map((c) => [c.label, c.session, c.detail]), [['the real title', 'proj-3', 'proj-3 · /workspace']]);
  assert.deepEqual(transitions([{ ...titled, state: 'working' }], [titled]).map((t) => [t.name, t.label]), [['proj-3', 'the real title']]);
});
