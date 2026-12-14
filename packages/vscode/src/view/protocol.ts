/** Messages between the sessions view and the extension host (spec §6). */
import type { TreeView } from '../model.js';

/** VS Code settings the webview cannot read itself. */
export interface ViewSettings {
  /** `workbench.tree.indent`, px. */
  indent: number;
  /** `workbench.tree.renderIndentGuides`. */
  indentGuides: 'none' | 'onHover' | 'always';
  /** `berth.hover.delay`, else `workbench.hover.delay`, ms. */
  hoverDelay: number;
  /** `berth.view.details`: compact connection markers. */
  details: boolean;
  /** Base URI of media/agents, for agent icons. */
  agentIcons: string;
  hostIcons?: Record<string, string>;
}

export type ToView =
  | { type: 'model'; model: TreeView; flatten: boolean }
  | { type: 'settings'; settings: ViewSettings }
  | { type: 'dismissDetails' }
  | { type: 'error'; message: string }
  | { type: 'copyResult'; id: number; success: boolean }
  /** Edit this session's name in its row; `value` and `problem` reopen a refused rename. */
  | { type: 'rename'; session: string; value?: string; problem?: string }
  | { type: 'nameProblem'; value: string; problem: string }
  /** A follow-up shown under a row, with one action. */
  | { type: 'offer'; session: string; text: string; action: string }
  | { type: 'pickAgent'; cwd: string; agents: AgentChoice[] }
  | { type: 'openDetails'; session: string };

export interface AgentChoice { id: string; label: string; description: string }

export type FromView = { type: 'checkRecovery'; session: string } | { type: 'copy'; id: number; value: string } | { type: 'ready' } | { type: 'retry' } | { type: 'new' } | { type: 'show'; session: string } | { type: 'rename'; session: string; to: string } | { type: 'validateName'; value: string } | { type: 'focusView' } | { type: 'acceptOffer'; session: string }
  | { type: 'recoveryAction'; session: string; action: string } | { type: 'newIn'; cwd: string; agent?: string } | { type: 'detailsVisibility'; visible: boolean }
  | { type: 'moveGroup'; cwd: string; target: string; after: boolean } | { type: 'shiftGroup'; cwd: string; delta: -1 | 1 };

/** What the view puts in `data-vscode-context`; context-menu commands receive it. */
export interface MenuContext {
  webviewSection?: 'session' | 'group';
  session?: string;
  groupCwd?: string;
  berthItem?: string;
}
