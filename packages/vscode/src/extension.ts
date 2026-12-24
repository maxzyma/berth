/** Berth for VS Code: glue between the editor API and the controller (spec §6). */
import { existsSync } from 'node:fs';
import * as vscode from 'vscode';
import { randomUUID } from 'node:crypto';
import { executionHostSupported, legacyWorkspaceKey, ITERM2_REQUIREMENT } from '@berthdev/berth';
import { hookInstallNotice, hookStatus, hookTarget, limitSynchronousLockWait, renameCommand, versionInspector, ADAPTERS, shellSplit, captureProfile, profileAtRoot, profileEnvironment, type AgentProfile, HostRegistration, createContext, type SessionRow } from '@berthdev/berth';
import { createSessionFollower } from './sessionFollow.js';
import { EnvironmentSetup } from './environmentSetup.js';
import { showUnsupportedHost } from './unsupportedHost.js';
import { resolveHostIcons } from './hostIcons.js';
import { createSession, renameSession, sampleDoctor, sampleInventory, sampleSessions } from './inventory.js';
import { createLayoutQueue } from './layoutRuntime.js';
import { createLayoutIntroduction } from './layoutIntro.js';
import { usePreparedLayout, finishPreparedLayout } from './profileSetup.js';
import { recoveryCheckItems } from './recoveryCheck.js';
import { LayoutStore } from './layoutStore.js';
import { Controller } from './controller.js';
import { withReadiness, compareFolders, folderLabel, sessionChoices, defaultFolder, explorerTarget, launcherPicksAgent, orderAgents, placed, familyOf, sessionNameProblem, type Place, type TreeView } from './model.js';
import { applyGroupOrder, moveGroup, savedGroupOrder, shiftGroup } from './groupOrder.js';
import { reminderChoices } from './reminders.js';
import type { MenuContext } from './view/protocol.js';
import { SessionsView, VIEW_ID } from './view/sessionsView.js';
import { hookRuntimeCurrent, hookRuntimePath, installBundledHooks, markAttachedClients, prepareHookRuntime } from './hookRuntime.js';
import { TmuxHooks } from './tmuxHooks.js';
import { Iterm2Integration } from './iterm2Integration.js';
import { SETUP_DECLINED, SetupReminder } from './setupReminder.js';
import { HANDOFF, WORKSPACE_KEY, FORMER_KEYS, addDecision, formerKeys, handoffArrived, type Handoff } from './workspaceFolders.js';
import { TerminalHost, currentWorkspaceIdentity } from './terminalHost.js';

const REFRESH_MS = 2000;
const TERMINAL_OWNER = 'berth.terminalOwner';
const GROUP_ORDER = 'berth.groupOrder';
const PINNED = 'berth.pinnedSessions';
const REMINDERS = 'berth.reminders';
const LAYOUT_BACKUP = 'berth.layoutBackup';
const LAYOUT_VALUES = 'berth.layoutAppliedValues';
const BERTH_CONTAINER = 'workbench.view.extension.berth';
const APPLIED_LAYOUT = 'berth.appliedLayoutVersion';

/** A folder's place in the folder picker, by icon and colour (spec §6). */
const PLACE_ICONS: Record<Place, vscode.ThemeIcon> = {
  workspace: new vscode.ThemeIcon('home', new vscode.ThemeColor('charts.blue')),
  root: new vscode.ThemeIcon('root-folder'),
  inside: new vscode.ThemeIcon('file-directory'),
  outside: new vscode.ThemeIcon('folder-library', new vscode.ThemeColor('disabledForeground')),
};

/** A session named by a command argument: a name, or the context of a right-clicked card. */
function sessionArg(arg: unknown): string | undefined {
  if (typeof arg === 'string') return arg;
  return (arg as MenuContext | undefined)?.session;
}

export async function activate(context: vscode.ExtensionContext): Promise<void> {
  if (!executionHostSupported()) {
    showUnsupportedHost(context);
    return;
  }
  void vscode.commands.executeCommand('setContext', 'berth.detailsVisible', false);
  // Editor-host operations never freeze the event loop for the background lock wait.
  limitSynchronousLockWait(5_000);
  let runtimeReplaced = false;
  try {
    const bundle = context.asAbsolutePath('dist/cli.mjs'), storage = context.globalStorageUri.fsPath;
    runtimeReplaced = existsSync(hookRuntimePath(storage)) && !hookRuntimeCurrent(bundle, storage);
    prepareHookRuntime(bundle, storage);
  } catch (error) {
    console.error('Berth: could not update the persistent hook runtime', error);
  }
  const socket = vscode.workspace.getConfiguration('berth').get<string>('tmuxSocket', '');
  const ctx = createContext({ ...process.env, ...(socket ? { BERTH_TMUX_SOCKET: socket } : {}) });
  if (runtimeReplaced) {
    void markAttachedClients(context.globalStorageUri.fsPath, ctx.env)
      .catch((error) => console.error('Berth: could not mark attached clients', error));
  }
  const identity = currentWorkspaceIdentity();
  const registration = new HostRegistration(ctx.config.stateDir, vscode.env.appName, identity);
  registration.update([]);
  const folderUris = () => (vscode.workspace.workspaceFolders ?? []).map((folder) => folder.uri.toString());
  // The window just became a multi-root workspace at Berth's request: its state follows it (spec §6).
  const handoff = context.globalState.get<Handoff>(HANDOFF);
  const arrived = handoffArrived(handoff, folderUris(), !!vscode.workspace.workspaceFile, Date.now());
  if (arrived) for (const [key, value] of Object.entries(handoff.state)) await context.workspaceState.update(key, value);
  if (handoff) await context.globalState.update(HANDOFF, undefined);
  const former = formerKeys(identity?.key, context.workspaceState.get<string>(WORKSPACE_KEY),
    legacyWorkspaceKey(folderUris(), vscode.workspace.workspaceFile?.toString()),
    context.workspaceState.get<string[]>(FORMER_KEYS, []), arrived ? handoff.from : undefined);
  await context.workspaceState.update(FORMER_KEYS, former);
  await context.workspaceState.update(WORKSPACE_KEY, identity?.key);
  const terminalOwner = context.workspaceState.get<string>(TERMINAL_OWNER) || randomUUID();
  await context.workspaceState.update(TERMINAL_OWNER, terminalOwner);
  const host = new TerminalHost(ctx, registration, terminalOwner, former);
  context.subscriptions.push(host);
  const controller = new Controller(ctx, host, options => createSession(context.asAbsolutePath('dist/cli.mjs'), ctx.env, options),
    (from, to) => renameSession(context.asAbsolutePath('dist/cli.mjs'), ctx.env, from, to));
  const introduceLayout = createLayoutIntroduction({
    eligible: () => !!(vscode.workspace.workspaceFile || vscode.workspace.workspaceFolders?.length) && !vscode.env.remoteName && context.globalState.get(APPLIED_LAYOUT) === undefined
      && !vscode.workspace.getConfiguration('berth').inspect<string>('layout.managedProfile')?.globalValue,
    seen: () => context.globalState.get<boolean>('berth.layoutIntroductionKept', false),
    remember: () => context.globalState.update('berth.layoutIntroductionKept', true),
    show: () => vscode.window.showInformationMessage(
      'Use Berth’s layout with sessions on the left and Explorer on the right? It uses a separate VS Code profile, including its settings and extensions.',
      'Use Berth Layout', 'Keep Current Layout'),
    create: () => vscode.commands.executeCommand('berth.applyLayout'),
  });
  // A stopped session whose folder is gone cannot be opened: say why and offer what can be done (spec §5.4).
  /** What the user sees a session called (spec §4.4); the name stays its address. */
  const called = (name: string): string => controller.row(name)?.label ?? name;
  const show = async (name: string): Promise<void> => {
    const row = controller.row(name);
    if (row && !row.live && row.cwdMissing) {
      const repair = 'Choose Recovery Folder…', forget = 'Forget Session…';
      const picked = await vscode.window.showWarningMessage(`${called(name)} cannot be restored: its folder no longer exists (${row.cwd}).`, repair, forget);
      if (picked) await vscode.commands.executeCommand(picked === repair ? 'berth.recoveryFolder' : 'berth.forget', { session: name });
      return;
    }
    await controller.show(name);
    if (row?.managed && !row.cwdMissing) void addFolder(row.cwd);
  };
  const declinedFolders = new Set<string>();
  // VS Code cancels what is in flight when it restarts extensions for the new workspace; that is not a failure to report.
  let leaving = false;
  const report = (error: Error) => { if (!leaving) void vscode.window.showErrorMessage(`Berth: ${error.message}`); };
  /** The user acted on a session in a folder outside the workspace: bring the folder in (spec §6). */
  const addFolder = async (cwd: string): Promise<void> => {
    const current = vscode.workspace.workspaceFolders ?? [];
    const settings = vscode.workspace.getConfiguration('berth');
    const multiRoot = !!vscode.workspace.workspaceFile;
    let decision = addDecision({
      outside: familyOf(cwd, current.map((folder) => folder.uri.fsPath)) < 0, mode: settings.get<string>('workspace.addFolders', 'ask'),
      multiRoot, remote: !!vscode.env.remoteName, declined: declinedFolders.has(cwd) });
    if (decision === 'ask') {
      const add = 'Add', always = 'Always Add', later = 'Not Now';
      const picked = await vscode.window.showInformationMessage(
        `Add ${folderLabel(cwd)} to this window's workspace, so its files are in the Explorer? Extensions restart once; terminals and editors stay open.`,
        add, always, later);
      if (picked === always) await settings.update('workspace.addFolders', 'always', vscode.ConfigurationTarget.Global);
      if (picked !== add && picked !== always) declinedFolders.add(cwd);
      decision = picked === add || picked === always ? 'add' : 'skip';
    }
    if (decision !== 'add') return;
    const uri = vscode.Uri.file(cwd);
    if (!multiRoot) {
      leaving = true;
      const carried = [TERMINAL_OWNER, PINNED, REMINDERS, GROUP_ORDER].flatMap((key) => {
        const value = context.workspaceState.get(key);
        return value === undefined ? [] : [[key, value] as const];
      });
      await context.globalState.update(HANDOFF, { at: Date.now(), folders: [...folderUris(), uri.toString()], from: currentWorkspaceIdentity()?.key, state: Object.fromEntries(carried) } satisfies Handoff);
    }
    // In some editor modes the workspace is not an extension's to change; the folder then stays outside.
    if (!vscode.workspace.updateWorkspaceFolders(current.length, 0, { uri }) && !multiRoot) {
      leaving = false;
      await context.globalState.update(HANDOFF, undefined);
    }
  };
  let showing: Promise<unknown> = Promise.resolve();
  const view = new SessionsView(context.extensionUri, (message) => {
    if (message.type === 'checkRecovery' && typeof message.session === 'string') void vscode.commands.executeCommand('berth.checkRecovery', { session: message.session });
    if (message.type === 'rename' && typeof message.session === 'string' && typeof message.to === 'string') void renameTo(message.session, message.to);
    if (message.type === 'validateName' && typeof message.value === 'string') view.post({ type: 'nameProblem', value: message.value, problem: sessionNameProblem(message.value) ?? '' });
    if (message.type === 'acceptOffer') {
      const offer = offers.get(message.session);
      offers.delete(message.session);
      if (offer) controller.sendAgentLine(message.session, offer.agent, offer.line);
    }
    if (message.type === 'recoveryAction' && typeof message.session === 'string') void repair(message.session, message.action).catch(report);
    if (message.type === 'show') showing = show(message.session).then(() => refresh()).catch(report);
    // The first click of a double-click shows the terminal, which takes focus; the field opened by the second takes it back.
    if (message.type === 'focusView') void showing.then(() => view.focus());
    if (message.type === 'ready' || message.type === 'retry') void refresh();
    if (message.type === 'new') void vscode.commands.executeCommand('berth.new');
    if (message.type === 'newIn') void startSession(message.cwd, { agent: message.agent, inPlace: true });
    if (message.type === 'detailsVisibility' && !message.visible && readiness) { readiness = undefined; renderLocal(); }
    if (message.type === 'detailsVisibility') void vscode.commands.executeCommand('setContext', 'berth.detailsVisible', message.visible);
    if (message.type === 'moveGroup') reorderGroups((shown, saved) => moveGroup(shown, saved, message.cwd, message.target, message.after));
    if (message.type === 'shiftGroup') reorderGroups((shown, saved) => shiftGroup(shown, saved, message.cwd, message.delta));
  }, vscode.Uri.joinPath(context.globalStorageUri, 'host-icons'));
  void resolveHostIcons(context.globalStorageUri.fsPath).then(icons => view.setHostIcons(icons));
  context.subscriptions.push(view, vscode.window.registerWebviewViewProvider(VIEW_ID, view));
  host.focusSession = (name) => void show(name).catch(report);
  // Follow the shown session in the explorer when its folder is in the workspace.
  const follower = createSessionFollower({
    current: () => vscode.window.activeTerminal,
    collapse: () => vscode.commands.executeCommand('workbench.files.action.collapseExplorerFolders'),
    reveal: target => vscode.commands.executeCommand('revealInExplorer', vscode.Uri.file(target)),
    focus: terminal => { if (terminal.exitStatus === undefined) terminal.show(); },
  });
  const follow = (row: SessionRow) => {
    if (!vscode.workspace.getConfiguration('berth').get<boolean>('explorer.followSession', true)) return;
    const folders = (vscode.workspace.workspaceFolders ?? []).map((f) => f.uri.fsPath);
    const target = explorerTarget(row.cwd, folders);
    if (!target) return;
    void follower.follow(target).catch(error => console.error('Berth: could not follow the session folder', error));
  };
  host.onShown = follow;

  const installHooks = async (agent: string, profile = captureProfile(agent, ctx.env)) => {
    const name = ADAPTERS.find((a) => a.id === agent)?.displayName ?? agent;
    const result = await installBundledHooks(context.asAbsolutePath('dist/cli.mjs'), context.globalStorageUri.fsPath, agent, profileEnvironment(agent, profile, ctx.env));
    if (result.ok) void vscode.window.showInformationMessage(hookInstallNotice(agent, result.detail));
    else void vscode.window.showErrorMessage(`Berth: could not install ${name} hooks: ${result.detail}`);
    refresh();
  };

  const checkedHookProfiles = new Set<string>();
  const upgradeHooks = (profile: AgentProfile) => {
    const env = profileEnvironment('codex', profile, ctx.env);
    const key = JSON.stringify(profile);
    if (checkedHookProfiles.has(key)) return;
    checkedHookProfiles.add(key);
    void installBundledHooks(context.asAbsolutePath('dist/cli.mjs'), context.globalStorageUri.fsPath, 'codex', env, 'upgrade').then(result => {
      if (!result.ok) { console.error(`Berth hook upgrade: ${result.detail}`); return; }
      try {
        if (JSON.parse(result.detail).changed) void vscode.window.showInformationMessage(
          'Berth added missing Codex activity hooks. Review the new definitions in Codex /hooks. State and summaries update after events arrive.');
      } catch (error) { console.error('Berth hook upgrade returned an invalid result', error); }
    });
  };
  upgradeHooks(captureProfile('codex', ctx.env));

  let environmentReady = false;
  let startupCompleted = false;
  let refreshTask: Promise<void> | undefined;
  let refreshAgain = false;
  let terminalRevision = 0;
  /** Readiness findings shown in one session's details until they close (spec §6). */
  let readiness: { session: string; items: ReturnType<typeof recoveryCheckItems> } | undefined;
  const shownTree = (tree: TreeView) => readiness ? withReadiness(tree, readiness.session, readiness.items) : tree;
  const renderLocal = () => view.update(shownTree(controller.tree()));
  // Folder group order is saved per workspace (spec §6).
  const groupOrder = () => savedGroupOrder(context.workspaceState.get(GROUP_ORDER));
  host.groupOrder = groupOrder;
  // Pins are a view preference saved per workspace (spec §6).
  host.pinned = () => new Set(context.workspaceState.get<string[]>(PINNED) ?? []);
  host.savePinned = (names) => void context.workspaceState.update(PINNED, names).then(renderLocal);
  // Reminders: session name to due time, saved per workspace; checked every 30 s (spec §6).
  host.reminders = () => new Map(Object.entries(context.workspaceState.get<Record<string, number>>(REMINDERS) ?? {}));
  host.saveReminders = (entries) => void context.workspaceState.update(REMINDERS, Object.fromEntries(entries)).then(renderLocal);
  const reminderTimer = setInterval(() => { if (controller.fireDueReminders().length) renderLocal(); }, 30_000);
  context.subscriptions.push({ dispose: () => clearInterval(reminderTimer) });
  const reorderGroups = (next: (shown: readonly string[], saved: readonly string[]) => string[]) => {
    const shown = controller.tree().groups.map((group) => group.cwd);
    void context.workspaceState.update(GROUP_ORDER, next(shown, groupOrder())).then(renderLocal);
  };
  let sampleSequence = 0;
  let publishedSequence = 0;
  let knownTask: Promise<void> | undefined;
  let knownAgain = false;
  const refreshKnown = (): Promise<void> => {
    if (!environmentReady) return Promise.resolve();
    if (knownTask) { knownAgain = true; return knownTask; }
    knownTask = (async () => {
      do {
        knownAgain = false;
        const revision = terminalRevision;
        const sequence = ++sampleSequence;
        try {
          const rows = await sampleSessions(context.asAbsolutePath('dist/cli.mjs'), ctx.env, process.execPath, true);
          if (revision !== terminalRevision) { knownAgain = true; continue; }
          if (sequence < publishedSequence) continue;
          publishedSequence = sequence;
          view.update(shownTree(controller.acceptKnownSessions(rows)));
        } catch (error) {
          view.message = `Berth: ${(error as Error).message}`;
        }
      } while (knownAgain);
    })().finally(() => { knownTask = undefined; });
    return knownTask;
  };
  // The timer and focus changes list at the core's pace; a session event or a user action asks for discovery now (spec §4.3).
  let discoverNow = false;
  const refresh = (requestAgain = true, discover = requestAgain): Promise<void> => {
    if (!environmentReady) return Promise.resolve();
    if (discover) discoverNow = true;
    if (refreshTask) {
      if (requestAgain) refreshAgain = true;
      return refreshTask;
    }
    refreshTask = (async () => {
      do {
        refreshAgain = false;
        try {
          await host.updateTerminalPids();
          const attachment = await controller.mainAttachment();
          const session = attachment?.session;
          if (session && attachment) {
            host.noteMainSession(session);
            if (await controller.settleLaunch(session, attachment.terminalPid)) {
              const row = controller.row(session);
              if (row) follow(row);
            }
          }
          const revision = terminalRevision;
          const sequence = ++sampleSequence;
          const paced = !discoverNow;
          discoverNow = false;
          const sample = await sampleInventory(context.asAbsolutePath('dist/cli.mjs'), ctx.env, undefined, paced);
          if (revision !== terminalRevision) { refreshAgain = true; continue; }
          for (const row of sample.rows) if (row.agent === 'codex' && row.profile) upgradeHooks(row.profile);
          await host.updateTerminalPids();
          if (revision !== terminalRevision) { refreshAgain = true; continue; }
          if (sequence < publishedSequence) { refreshAgain = true; continue; }
          publishedSequence = sequence;
          const { tree: model } = controller.acceptInventory(sample.rows, sample.branches);
          view.update(shownTree(model));
          view.message = undefined;
          view.title = model.groups.length === 1 && model.groups[0].place === 'workspace' ? [model.groups[0].label, model.groups[0].branch].filter(Boolean).join(' · ') : undefined;
          view.badge = model.waiting;
        } catch (error) {
          view.message = `Berth: ${(error as Error).message}`;
        }
      } while (refreshAgain);
    })().finally(() => { refreshTask = undefined; });
    return refreshTask;
  };
  const guarded = (fn: (name: string, arg: unknown) => unknown | Promise<unknown>) => async (arg: unknown) => {
    const name = sessionArg(arg);
    if (!name) return;
    try {
      await fn(name, arg);
    } catch (error) {
      report(error as Error);
    }
    refresh();
  };

  const command = (id: string, fn: (...args: unknown[]) => unknown) => context.subscriptions.push(vscode.commands.registerCommand(id, fn));
  command('berth.moveFolderUp', (arg: unknown) => {
    const cwd = (arg as MenuContext | undefined)?.groupCwd;
    if (cwd) reorderGroups((shown, saved) => shiftGroup(shown, saved, cwd, -1));
  });
  command('berth.moveFolderDown', (arg: unknown) => {
    const cwd = (arg as MenuContext | undefined)?.groupCwd;
    if (cwd) reorderGroups((shown, saved) => shiftGroup(shown, saved, cwd, 1));
  });
  command('berth.resetFolderOrder', () => void context.workspaceState.update(GROUP_ORDER, undefined).then(renderLocal));
  command('berth.refresh', () => refresh());
  command('berth.dismissDetails', () => view.dismissDetails());
  command('berth.focus', guarded((name) => show(name)));
  command('berth.openHere', guarded((name) => show(name)));
  command('berth.openToSide', guarded((name) => controller.openToSide(name)));
  command('berth.checkRecovery', guarded(async (name) => {
    const cli = context.asAbsolutePath('dist/cli.mjs');
    const findings = await sampleDoctor(cli, ctx.env);
    const row = (await sampleSessions(cli, ctx.env)).find(row => row.name === name);
    if (!row) throw new Error('Session no longer exists. Refresh the list.');
    readiness = { session: name, items: recoveryCheckItems(row, findings) };
    renderLocal();
    view.post({ type: 'openDetails', session: name });
  }));
  const repair = async (name: string, action: string) => {
    const row = controller.row(name);
    if (action === 'hooks' && row?.profile) await installHooks(row.agent, row.profile);
    else if (action === 'inspect' && ctx.tmux.hasSession(name)) await controller.show(name);
    else if (action === 'profile' || action === 'options' || action === 'folder') {
      const commands = { profile: 'berth.recoveryProfile', options: 'berth.recoveryOptions', folder: 'berth.recoveryFolder' };
      await vscode.commands.executeCommand(commands[action], { session: name, resumeAfterRepair: false });
    }
    refresh();
  };
  const sessionDiagnostics = async () => {
    try {
      const findings = await sampleDoctor(context.asAbsolutePath('dist/cli.mjs'), ctx.env);
      if (!findings.length) {
        void vscode.window.showInformationMessage('Berth: no configuration problems detected. Agent session recovery is confirmed separately by each agent.');
        return;
      }
      const chosen = await vscode.window.showQuickPick(findings.map((finding) => ({
        label: finding.session ?? 'Setup', detail: finding.problem, finding,
      })), { title: 'Berth: Diagnose Problems', matchOnDetail: true, placeHolder: 'Select a hook finding to install, or a live session to inspect' });
      if (chosen?.finding.installHooksFor) await installHooks(chosen.finding.installHooksFor, chosen.finding.profile);
      else if (chosen?.finding.session && ctx.tmux.hasSession(chosen.finding.session)) await controller.show(chosen.finding.session);
      await refresh();
    } catch (error) {
      void vscode.window.showErrorMessage(`Berth: ${(error as Error).message}`);
    }
  };
  const tmuxHooks = new TmuxHooks(context, ctx.env);
  const iterm2 = new Iterm2Integration(context, ctx.env);
  const reminder = new SetupReminder({
    declined: () => context.globalState.get<string[]>(SETUP_DECLINED, []),
    decline: keys => context.globalState.update(SETUP_DECLINED, [...new Set([...context.globalState.get<string[]>(SETUP_DECLINED, []), ...keys])]),
    notify: (text, ...actions) => vscode.window.showInformationMessage(text, ...actions),
    pick: async items => (await vscode.window.showQuickPick(items.map(item => ({ label: item.label, detail: item.detail, picked: true, item })),
      { title: 'Berth Setup', canPickMany: true, placeHolder: 'Install the selected hooks' }))?.map(choice => choice.item),
    failed: message => void vscode.window.showErrorMessage(`Berth: ${message}`),
    agentHooks: agent => hookStatus(agent, profileEnvironment(agent, captureProfile(agent, ctx.env), ctx.env)),
    agentHookOther: agent => {
      const target = hookTarget(agent, profileEnvironment(agent, captureProfile(agent, ctx.env), ctx.env));
      return target && target.cli !== hookRuntimePath(context.globalStorageUri.fsPath) ? target.cli : undefined;
    },
    installAgentHooks: agent => installHooks(agent),
    tmuxHooks: () => { const found = tmuxHooks.inspect(); return { ...found, key: TmuxHooks.key(found) }; },
    installTmuxHooks: async () => {
      await tmuxHooks.install();
      void vscode.window.showInformationMessage('Berth tmux hooks now run this extension\'s Berth.');
    },
    iterm2: () => { const found = iterm2.inspect(); return { ...found, key: Iterm2Integration.key(found) }; },
    installIterm2: async () => {
      await iterm2.install();
      void vscode.window.showInformationMessage('Berth for iTerm2 now runs this extension\'s Berth. Restart iTerm2 to load it. ' + ITERM2_REQUIREMENT);
    },
  });
  const remind = (agents: string[]) => void reminder.offer(agents).catch((error: Error) => console.error('Berth setup reminder failed', error));
  const setup = new EnvironmentSetup(context, ctx.env, ready => {
    const alreadyReady = environmentReady && startupCompleted;
    environmentReady = ready;
    view.message = ready ? undefined : 'Environment setup is required. Open Diagnose Problems from the Berth menu.';
    if (!ready || alreadyReady) return;
    if (!startupCompleted) {
      startupCompleted = true;
      // Known sessions first, so a reload never shows an empty list while restore and discovery run.
      void refreshKnown();
      const started = host.updateTerminalPids().then(() => controller.startup()).then(() => refresh()).catch((error: Error) => {
        view.message = `Berth: ${error.message}`;
      });
      const repaired = tmuxHooks.maintain().catch((error: Error) => { void vscode.window.showErrorMessage(error.message); });
      const introduced = introduceLayout().catch((error: Error) => { void vscode.window.showErrorMessage(`Berth: ${error.message}`); });
      // After startup prompts, so only one Berth notification asks at a time.
      void Promise.all([started, repaired, introduced]).then(() => remind(controller.liveAgents()));
    } else {
      void introduceLayout().catch((error: Error) => vscode.window.showErrorMessage(`Berth: ${error.message}`));
    }
    void refresh();
  }, sessionDiagnostics, tmuxHooks);
  command('berth.checkSetup', () => setup.review());
  command('berth.findSession', async () => {
    try {
      const choices = sampleSessions(context.asAbsolutePath('dist/cli.mjs'), ctx.env).then(sessionChoices);
      const chosen = await vscode.window.showQuickPick(choices, {
        title: 'Find a Session', placeHolder: 'Search name, agent session or folder',
        matchOnDescription: true, matchOnDetail: true,
      });
      if (chosen) await controller.show(chosen.session);
      await refresh();
    } catch (error) {
      void vscode.window.showErrorMessage(`Berth: ${(error as Error).message}`);
    }
  });
  command('berth.nextAttention', async () => {
    try {
      const next = await controller.showNextAttention(host.mainSession());
      if (!next) void vscode.window.showInformationMessage('Berth: no session is waiting for you.');
      await refresh();
    } catch (error) {
      void vscode.window.showErrorMessage(`Berth: ${(error as Error).message}`);
    }
  });
  command('berth.detach', guarded((name) => controller.detach(name)));
  command('berth.copyName', guarded((name) => vscode.env.clipboard.writeText(name)));
  // Rename is edited in the row (spec §6); the command only starts the edit.
  command('berth.rename', guarded((name) => view.post({ type: 'rename', session: name })));
  /** Command naming offered under a renamed row (spec §4.2.1), by session name. */
  const offers = new Map<string, { agent: string; line: string }>();
  const renameTo = async (name: string, to: string) => {
    if (!to || to === name) return;
    try {
      await controller.rename(name, to);
    } catch (error) {
      view.post({ type: 'rename', session: name, value: to, problem: (error as Error).message });
      return;
    }
    offers.delete(name);
    // Only for agents without a terminal-free path, typed after the user confirms.
    const row = controller.row(to);
    const adapter = row?.live ? ADAPTERS.find(a => a.id === row.agent) : undefined;
    const line = adapter && renameCommand(adapter.id, versionInspector(ctx.env)(adapter, row?.cwd).version, to);
    refresh();
    if (!adapter || !line) return;
    offers.set(to, { agent: adapter.id, line });
    view.post({ type: 'offer', session: to, action: 'Type Command',
      text: `${adapter.displayName} keeps its old session name. Type "${line}" into it? Text already typed there would be combined with it.` });
  };
  command('berth.recoveryFolder', guarded(async (name, arg) => {
    const chosen = await vscode.window.showOpenDialog({ title: `Choose recovery folder for ${called(name)}`, canSelectFolders: true, canSelectFiles: false, canSelectMany: false, openLabel: 'Use Folder' });
    if (!chosen?.[0]) return;
    controller.relocateRecovery(name, chosen[0].fsPath);
    if ((arg as { resumeAfterRepair?: boolean } | undefined)?.resumeAfterRepair !== false) await controller.show(name);
  }));
  command('berth.recoveryOptions', guarded(async (name, arg) => {
    const options = await vscode.window.showInputBox({
      title: `Review recovery options for ${called(name)}`,
      prompt: 'Enter supported agent options with shell quoting. Leave empty to use agent defaults.',
      placeHolder: '--model <model> — quote values containing spaces',
      validateInput: (value) => { try { shellSplit(value); return undefined; } catch (error) { return (error as Error).message; } },
    });
    if (options === undefined) return;
    controller.setRecoveryOptions(name, shellSplit(options));
    if ((arg as { resumeAfterRepair?: boolean } | undefined)?.resumeAfterRepair !== false) await controller.show(name);
  }));
  command('berth.recoveryProfile', guarded(async (name, arg) => {
    const chosen = await vscode.window.showOpenDialog({ title: `Choose agent profile for ${called(name)}`, canSelectFolders: true, canSelectFiles: false, canSelectMany: false, openLabel: 'Use Agent Profile' });
    if (!chosen?.[0]) return;
    controller.setRecoveryProfile(name, chosen[0].fsPath);
    if ((arg as { resumeAfterRepair?: boolean } | undefined)?.resumeAfterRepair !== false) await controller.show(name);
  }));
  command('berth.retryRecovery', guarded(async (name) => {
    const choice = await vscode.window.showWarningMessage(`Retry recovery for ${called(name)}? This ends the current attempt and resumes its saved agent session ID.`, { modal: true }, 'Retry Recovery');
    if (choice === 'Retry Recovery') await controller.retryRecovery(name);
  }));
  command('berth.kill', guarded(async (name) => {
    const ok = await vscode.window.showWarningMessage(`Kill session ${called(name)}? The agent process ends.`, { modal: true }, 'Kill');
    if (ok === 'Kill') controller.kill(name);
  }));
  const launcher = () => vscode.workspace.getConfiguration('berth').get<string>('customLauncher', '');
  const agentChoices = (forNewSession: boolean) => {
    const custom = forNewSession ? launcher() : '';
    const via = custom ? ` · ${custom.trim().split(/\s+/)[0].split('/').pop()}` : '';
    return orderAgents(ADAPTERS, vscode.workspace.getConfiguration('berth').get<string[]>('newSession.order', [])).map((a) => ({
      label: a.displayName,
      description: a.id === 'shell' ? a.id : `${a.id}${via}`,
      id: a.id,
    }));
  };
  const pickAgent = async (forNewSession = false) => {
    const custom = forNewSession ? launcher() : '';
    return (await vscode.window.showQuickPick(agentChoices(forNewSession),
      { placeHolder: custom ? 'Agent — agents start with your launcher, a shell with Berth' : 'Agent' },
    ))?.id;
  };
  command('berth.markRead', guarded((name) => controller.markRead(name)));
  command('berth.markUnread', guarded((name) => controller.markUnread(name)));
  command('berth.pin', guarded((name) => controller.pin(name)));
  command('berth.unpin', guarded((name) => controller.unpin(name)));
  // One command per offered time: a context submenu cannot take arguments (spec §6).
  for (const index of [0, 1, 2, 3]) command(`berth.remind.${index}`, guarded((name) => controller.remind(name, reminderChoices(new Date())[index].at)));
  command('berth.cancelReminder', guarded((name) => controller.cancelReminder(name)));
  command('berth.forget', guarded(async (name) => {
    const ok = await vscode.window.showWarningMessage(`Forget ${called(name)}? It will not be restored.`, { modal: true }, 'Forget');
    if (ok === 'Forget') controller.forget(name);
  }));
  command('berth.installHooks', async (arg: unknown) => {
    const name = sessionArg(arg);
    const row = name ? controller.row(name) : undefined;
    const agent = row?.agent ?? await pickAgent();
    if (!agent) return;
    let profile = row?.profile;
    if (row && !profile) {
      const chosen = await vscode.window.showOpenDialog({ title: `Choose ${agent} profile for hook installation`, canSelectFolders: true, canSelectFiles: false, canSelectMany: false, openLabel: 'Install Hooks Here' });
      if (!chosen?.[0]) return;
      try { profile = profileAtRoot(agent, ctx.env, chosen[0].fsPath); }
      catch (error) { void vscode.window.showErrorMessage((error as Error).message); return; }
    }
    await installHooks(agent, profile);
  });
  command('berth.adopt', guarded(async (name) => {
    const agent = await pickAgent();
    if (agent) controller.adopt(name, agent);
  }));
  const folders = () => (vscode.workspace.workspaceFolders ?? []).map((f) => f.uri.fsPath);
  // A project in the sessions view is a folder with sessions; a new session in a folder starts one.
  const pickFolder = async (): Promise<string | undefined> => {
    const known = [...new Set([...folders(), ...controller.tree().groups.map((g) => g.cwd)])];
    // Same order as the sessions view, including folders the user reordered.
    const defaults = known.map((cwd) => placed(cwd, folders())).sort(compareFolders);
    const items: (vscode.QuickPickItem & { path?: string })[] = applyGroupOrder(defaults, groupOrder())
      .map(({ cwd, place }) => ({ label: folderLabel(cwd), description: cwd, path: cwd, iconPath: PLACE_ICONS[place] }));
    items.push({ label: '$(folder-opened) Choose Folder…' });
    const pick = await vscode.window.showQuickPick(items, { placeHolder: 'Folder for the new session' });
    if (!pick) return undefined;
    if (pick.path) return pick.path;
    const chosen = await vscode.window.showOpenDialog({ canSelectFolders: true, canSelectFiles: false, canSelectMany: false });
    return chosen?.[0]?.fsPath;
  };
  const chooseSession = async (cwd: string | undefined, from: { agent?: string; inPlace?: boolean }) => {
    if (!cwd) return undefined;
    const custom = launcher();
    // A group's own action asks at that group; the view answers with the agent (spec §6).
    if (from.inPlace && !from.agent && !launcherPicksAgent(custom)) {
      view.post({ type: 'pickAgent', cwd, agents: agentChoices(true) });
      return undefined;
    }
    const agent = launcherPicksAgent(custom) ? undefined : from.agent ?? await pickAgent(true);
    if (agent === undefined && !launcherPicksAgent(custom)) return undefined;
    return { agent, cwd, custom, workspaceFolders: folders() };
  };
  const startSession = async (cwd: string | undefined, from: { agent?: string; inPlace?: boolean } = {}) => {
    const chosen = await chooseSession(cwd, from);
    if (!chosen) return;
    try {
      const options = { agent: chosen.agent, cwd: chosen.cwd, launcher: chosen.custom };
      const create = () => controller.newSession(chosen.agent, chosen.cwd, chosen.custom, chosen.workspaceFolders);
      // A custom launcher runs in the terminal, so it is inspected first; Berth's own
      // creation has the core inspect the launcher in the same process.
      if (chosen.custom && chosen.agent !== 'shell') {
        if (!await setup.ensure(options)) return;
        await create();
      } else if (!await setup.createWhenReady(options, create)) return;
      if (chosen.agent && chosen.agent !== 'shell') remind([chosen.agent]);
      terminalRevision++;
      renderLocal();
      void addFolder(chosen.cwd);
    } catch (error) {
      void vscode.window.showErrorMessage(`Berth: ${(error as Error).message}`);
    }
    refresh();
  };
  const shownCwd = () => {
    const shown = host.mainSession();
    return shown ? controller.row(shown)?.cwd : undefined;
  };
  command('berth.new', async () => startSession(defaultFolder(shownCwd(), folders()) ?? (await pickFolder())));
  command('berth.newChooseFolder', async () => startSession(await pickFolder()));
  command('berth.newInFolder', async (arg: unknown) => {
    const cwd = (arg as MenuContext | undefined)?.groupCwd;
    await startSession(cwd ?? (await pickFolder()), { inPlace: !!cwd });
  });
  const layoutStore = new LayoutStore(vscode.Uri.joinPath(context.globalStorageUri, 'layout.json').fsPath, () => ({
    schema: 1,
    backup: context.globalState.get(LAYOUT_BACKUP) ?? {},
    applied: context.globalState.get(LAYOUT_VALUES) ?? {},
    version: context.globalState.get(APPLIED_LAYOUT),
  }));
  const runLayout = createLayoutQueue();
  command('berth.applyLayout', () => runLayout(() => usePreparedLayout(context)));
  command('berth.revertLayout', () => vscode.commands.executeCommand('workbench.profiles.actions.switchProfile'));
  void vscode.commands.executeCommand('setContext', 'berth.legacyLayout', layoutStore.hasEvidence());
  command('berth.inspectLegacyLayout', async () => {
    // Preserve recovery evidence. Earlier journals cannot identify profile targets safely.
    const state = layoutStore.read();
    const document = await vscode.workspace.openTextDocument({ language: 'json', content: JSON.stringify(state, null, 2) });
    await vscode.window.showTextDocument(document, { preview: true });
  });

  context.subscriptions.push(
    view,
    vscode.window.onDidOpenTerminal(() => { terminalRevision++; renderLocal(); void refreshKnown(); void refresh(); }),
    vscode.window.onDidCloseTerminal((t) => { terminalRevision++; host.forget(t); renderLocal(); void refreshKnown(); void refresh(); }),
    { dispose: (() => { const timer = setInterval(() => void refresh(false), REFRESH_MS); return () => clearInterval(timer); })() },
  );
  let finishingLayout: Promise<void> | undefined;
  const finishLayout = () => {
    if (finishingLayout) return;
    finishingLayout = finishPreparedLayout(context).catch((error: Error) => {
      void vscode.window.showErrorMessage(`Berth: ${error.message}`);
    }).finally(() => { finishingLayout = undefined; });
  };
  context.subscriptions.push(vscode.workspace.onDidChangeConfiguration(event => {
    if (event.affectsConfiguration('berth.layout.managedProfile')) finishLayout();
  }));
  finishLayout();
  void setup.startup();
  // Switching to one of Berth's terminals follows its session in the explorer.
  context.subscriptions.push(
    vscode.window.onDidChangeActiveTerminal((terminal) => {
      follower.cancel();
      renderLocal();
      const session = terminal && host.sessionOf(terminal);
      const row = session ? controller.row(session) : undefined;
      if (row) follow(row);
      void refresh(true, false);
    }),
    vscode.window.tabGroups.onDidChangeTabs(() => { follower.cancel(); renderLocal(); void refresh(true, false); }),
    vscode.window.tabGroups.onDidChangeTabGroups(() => { follower.cancel(); renderLocal(); void refresh(true, false); }),
  );
  refresh();
}

export function deactivate(): void {}
