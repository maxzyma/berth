export { createContext, type Context } from './context.js';
export { loadConfig, type BerthConfig } from './config/index.js';
export { BerthError, ExitCode } from './errors.js';
export { Tmux, type LiveSession, type SessionMeta } from './tmux/client.js';
export { ADAPTERS, getAdapter, type Adapter } from './agents/registry.js';
export { keptArgs, launchCommand, resumeCommand } from './agents/commands.js';
export { installHooks, uninstallHooks, handleHook, metaForEvent, hookStatus, hookTarget, hookHint, hookSetupGuidance, hookInstallNotice, type HookStatus, type HookTarget } from './agents/hooks.js';
export { inventory, list, create, adopt, adoptLaunched, rename, end, forget, stamp, bellRang, clearBell, sendAgentLine, sessionNameIssue, suggestSessionName, BELL_NOTE, type LaunchSettlement, type SessionRow } from './registry/sessions.js';
export { doctor, ROW_FINDING_CODES, type Finding, type FindingCode } from './registry/doctor.js';
export { SnapshotStore, type Snapshot, type SnapshotSession } from './snapshot/store.js';
export { takeSnapshot, adoptDiscovered } from './snapshot/take.js';
export { detectAgent, discover } from './registry/discover.js';
export { ensure, restoreFrom, retryRecovery, relocateRecovery, setRecoveryProfile, setRecoveryOptions, type RestoreResult } from './restore/ensure.js';
export { presentCurrentState, presentState, sequencesFor } from './present/state.js';
export { inspectTmuxHooks, installTmux, uninstallTmux } from './tmux/install.js';
export { installIterm2, uninstallIterm2, inspectIterm2, ITERM2_REQUIREMENT, reattach, attachCommand, autoLaunchScript, type Tools } from './iterm2/install.js';
export { clientAttached, PANE_VARIABLE } from './present/attach.js';
export { toolsFor, resolveBinary } from './tools.js';

export { connections, detachTerminalClients, handoffTerminalClients, waitForAttachment, processAncestry, sessionForTerminal, type ConnectionInfo } from './tmux/connections.js';

export { HostRegistration, workspaceIdentity, legacyWorkspaceKey, registeredHosts, type WorkspaceIdentity } from './registry/hosts.js';

export { captureProfile, profileAtRoot, profileEnvironment, profileKey, profileRoot, readProfile, type AgentProfile } from './agents/profile.js';

export { shellQuote, shellSplit } from './shell.js';

export { limitSynchronousLockWait, StateBusyError, withAsyncLock } from './restore/lock.js';
export { writeConfigFile } from './config/write.js';

export { checkEnvironment, executionHostSupported, type EnvironmentReport, type DependencyCheck, type EnvironmentOptions } from './registry/environment.js';
export { dependencyInstall, type DependencyInstall } from './registry/dependency-install.js';
export { nameAgentSession, renameCommand, setCodexThreadName } from './agents/naming.js';
export { versionInspector } from './agents/capabilities.js';
