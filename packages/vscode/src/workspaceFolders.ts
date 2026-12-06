/** Adding a session's folder to the window's workspace (spec §6, Workspace folders). */

/** globalState: Berth's per-workspace state on its way into the workspace VS Code is about to create. */
export const HANDOFF = 'berth.workspaceHandoff';
/** workspaceState: the key this workspace last had, and the keys it had before. */
export const WORKSPACE_KEY = 'berth.workspaceKey';
export const FORMER_KEYS = 'berth.formerWorkspaceKeys';

/** VS Code restarts extensions within seconds; anything older was not this change. */
const HANDOFF_LIFETIME_MS = 120_000;

export interface Handoff {
  at: number;
  /** Folder URIs the new workspace will have. */
  folders: string[];
  /** The key the window had as a single folder. */
  from?: string;
  state: Record<string, unknown>;
}

export interface AddInput {
  /** Is the session's folder outside every workspace folder? */
  outside: boolean;
  mode: string;
  /** The window already has a workspace file, so adding costs nothing. */
  multiRoot: boolean;
  remote: boolean;
  /** The user already said Not Now for this folder in this window. */
  declined: boolean;
}

/** Add at once, ask first, or leave the folder outside. */
export function addDecision(input: AddInput): 'add' | 'ask' | 'skip' {
  if (!input.outside || input.mode === 'never') return 'skip';
  if (input.multiRoot) return 'add';
  // VS Code reloads a remote window for this instead of restarting extensions.
  if (input.remote || input.declined) return 'skip';
  return input.mode === 'always' ? 'add' : 'ask';
}

/** Is this the workspace the handoff was written for? */
export function handoffArrived(handoff: Handoff | undefined, folders: readonly string[], hasWorkspaceFile: boolean, now: number): handoff is Handoff {
  if (!handoff || !hasWorkspaceFile || now - handoff.at > HANDOFF_LIFETIME_MS) return false;
  const expected = [...handoff.folders].sort();
  const actual = [...folders].sort();
  return expected.length === actual.length && expected.every((folder, index) => folder === actual[index]);
}

/** Keys this workspace answered to before, so sessions stamped with them are still its own. */
export function formerKeys(current: string | undefined, last: string | undefined, legacy: string | undefined, saved: readonly string[], handoffFrom?: string): string[] {
  return [...new Set([...saved, last, last ? undefined : legacy, handoffFrom])].filter((key): key is string => !!key && key !== current);
}
