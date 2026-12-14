import { WORKING_ICON } from '../src/view/iconSemantics.js';
/**
 * The sessions view in the webview (spec §6). Renders the model the
 * extension sends; reports clicks. Rendered into light DOM: VS Code's native
 * context menu reads `data-vscode-context` by walking the document, which
 * does not enter shadow roots.
 */
import { LitElement, html, nothing, type TemplateResult } from 'lit';
import { repeat } from 'lit/directives/repeat.js';
import type { GroupView, RowView, TreeView } from '../src/model.js';
import type { AgentChoice, FromView, MenuContext, ToView, ViewSettings } from '../src/view/protocol.js';
import { ClipboardBridge } from './clipboard.js';
import { HoverCard } from './hover.js';
import { agentIcon, codicon, hostIcon } from './icons.js';

interface VsCodeApi {
  postMessage(message: FromView): void;
  getState(): SavedState | undefined;
  setState(state: SavedState): void;
}
declare function acquireVsCodeApi(): VsCodeApi;

interface SavedState {
  collapsed: string[];
  scrollTop: number;
}

const vscode = acquireVsCodeApi();
const OTHER = '\u0000other';
const PINNED = '\u0000pinned';
const PLACE_ICON = { workspace: 'home', root: 'root-folder', inside: 'file-directory', outside: 'folder-library' } as const;
/** Theme colours a workspace folder's letter tile may take (spec §6). */
const FAMILY_COLOURS = ['blue', 'yellow', 'green', 'purple', 'orange', 'red'];
const STATE_WORDS: Record<RowView['icon'], string> = {
  working: 'working',
  waiting: 'waiting for you',
  done: 'finished, unread',
  idle: 'idle',
  stopped: 'stopped',
  unmanaged: 'not an agent session',
};

/** One focusable line: a group header, a session card or a group's Show more. */
type Item = { id: string; kind: 'group'; group: GroupView | Other }
  | { id: string; kind: 'card'; row: RowView; level: number; group?: string }
  | { id: string; kind: 'more'; key: string; level: number; group?: string; attention: RowView['attention'] };
type Other = { cwd: string; label: string; rows: RowView[]; other: true; icon?: string };

/** Details follow keyboard focus only; focus left by a mouse click opens nothing (spec §6). */

/** Rows a group shows before Show more, and how many each activation adds (spec §6). */
const FIRST_ROWS = 5;
const MORE_ROWS = 10;
/** The Show more key of the flattened top level. */
const TOP = '\u0000top';

/** Drag data private to this view, so dropping a header in an editor or terminal inserts nothing. */
const GROUP_MIME = 'application/x-berth-group';

class BerthSessions extends LitElement {
  static properties = { editing: { state: true }, offer: { state: true }, menu: { state: true }, filter: { state: true }, dismissed: { state: true }, error: { state: true }, model: { state: true }, settings: { state: true }, focusId: { state: true }, selectedSession: { state: true }, drop: { state: true } };
  declare model: { tree: TreeView; flatten: boolean } | undefined;
  declare settings: ViewSettings | undefined;
  private selectedSession?: string;
  private error = '';
  private dismissed = '';
  declare focusId: string | undefined;
  private collapsed: Set<string>;
  /** Rows shown per group beyond the first five; not saved, so a reload starts at five. */
  private readonly shown = new Map<string, number>();
  /** The folder group being dragged, and where it would land (spec §6). */
  private dragging?: string;
  declare drop: { cwd: string; after: boolean } | undefined;
  /** The name being edited in its row (spec §6, In place). */
  declare editing: { session: string; initial: string; problem: string } | undefined;
  declare offer: { session: string; text: string; action: string } | undefined;
  /** The agents offered under a group for a new session there. */
  declare menu: { cwd: string; agents: AgentChoice[] } | undefined;
  declare filter: string | undefined;
  /** An element to focus once it is rendered: a renamed row, an opened field or menu. */
  private focusNext?: string;
  /** The user pressed outside the rename field or tabbed out of it. */
  private leaving = false;
  private readonly clipboard = new ClipboardBridge((message) => vscode.postMessage(message));
  private readonly hover = new HoverCard(
    (visible) => vscode.postMessage({ type: 'detailsVisibility', visible }),
    (value) => this.clipboard.write(value),
    (session) => vscode.postMessage({ type: 'checkRecovery', session }),
    (session, action) => vscode.postMessage({ type: 'recoveryAction', session, action }),
  );

  constructor() {
    super();
    const saved = vscode.getState();
    this.collapsed = new Set(saved?.collapsed ?? [OTHER]);
    window.addEventListener('message', (e: MessageEvent<ToView>) => this.receive(e.data));
    window.addEventListener('scroll', () => this.save(), { passive: true });
    document.addEventListener('pointerdown', (e) => { if (this.editing && !(e.target as Element).closest?.('input.rename')) this.leaving = true; }, { capture: true });
    window.addEventListener('focus', () => { if (this.editing) { this.focusNext = 'rename-input'; this.requestUpdate(); } });
    vscode.postMessage({ type: 'ready' });
  }

  protected createRenderRoot(): HTMLElement {
    return this;
  }

  private receive(message: ToView): void {
    if (message.type === 'copyResult') {
      this.clipboard.complete(message.id, message.success);
    } else if (message.type === 'rename') {
      const row = this.rows().find(r => r.name === message.session);
      if (row) this.startRename(row, message.value, message.problem);
    } else if (message.type === 'nameProblem') {
      const input = this.querySelector<HTMLInputElement>('input.rename');
      if (this.editing && input?.value === message.value) this.editing = { ...this.editing, problem: message.problem };
    } else if (message.type === 'offer') {
      this.offer = message;
    } else if (message.type === 'pickAgent') {
      this.hover.hide();
      this.collapsed.delete(message.cwd);
      this.filter = '';
      this.menu = { cwd: message.cwd, agents: message.agents };
      this.focusNext = 'agent-menu-0';
    } else if (message.type === 'openDetails') {
      this.reveal(message.session);
      void this.updateComplete.then(() => {
        const row = this.rows().find(r => r.name === message.session);
        const anchor = document.getElementById(`s:${message.session}`);
        if (row && anchor) this.hover.open(anchor, row.hover, this.settings, row.agent);
      });
    } else if (message.type === 'error') {
      this.error = message.message;
      if (!this.error) this.dismissed = '';
    } else if (message.type === 'dismissDetails') {
      this.hover.dismiss();
    } else if (message.type === 'model') {
      const first = !this.model;
      const rows = (tree: TreeView) => [...tree.pinned, ...tree.groups.flatMap(group => group.rows), ...tree.unmanaged];
      if (this.editing && !rows(message.model).some(row => row.name === this.editing!.session)) this.editing = undefined;
      if (this.offer && !rows(message.model).some(row => row.name === this.offer!.session)) this.offer = undefined;
      const previousActive = this.model && rows(this.model.tree).find(row => row.active)?.name;
      const nextRows = rows(message.model);
      const active = nextRows.find(row => row.active)?.name;
      if (active && active !== previousActive) this.selectedSession = active;
      else if (this.selectedSession && !nextRows.some(row => row.name === this.selectedSession)) this.selectedSession = undefined;
      // Reordering moves row nodes, which blurs the focused one; keep keyboard focus in the list.
      const hadFocus = this.contains(document.activeElement);
      this.model = { tree: message.model, flatten: message.flatten };
      if (hadFocus) void this.updateComplete.then(() => {
        // The row render made focusable: the same one if it remains, else the first.
        if (!this.editing && !this.contains(document.activeElement)) this.querySelector<HTMLElement>('.list [tabindex="0"]')?.focus();
      });
      if (first) requestAnimationFrame(() => window.scrollTo(0, vscode.getState()?.scrollTop ?? 0));
    } else {
      this.settings = message.settings;
      document.body.style.setProperty('--berth-indent', `${message.settings.indent}px`);
      document.body.dataset.guides = message.settings.indentGuides;
      this.hover.delay = message.settings.hoverDelay;
    }
  }

  private rows(): RowView[] {
    const tree = this.model?.tree;
    return tree ? [...tree.pinned, ...tree.groups.flatMap(group => group.rows), ...tree.unmanaged] : [];
  }

  /** Make a session's row visible: unfold its group and lift its Show more limit. */
  private reveal(session: string): void {
    const tree = this.model?.tree;
    if (!tree) return;
    const key = tree.pinned.some(r => r.name === session) ? PINNED : tree.unmanaged.some(r => r.name === session) ? OTHER
      : this.model!.flatten ? TOP : tree.groups.find(g => g.rows.some(r => r.name === session))?.cwd;
    if (key === undefined) return;
    this.collapsed.delete(key);
    this.shown.set(key, Number.MAX_SAFE_INTEGER);
    this.requestUpdate();
  }

  private startRename(row: RowView, value?: string, problem = ''): void {
    if (!/\blive\b/.test(row.contextValue)) return;
    this.hover.hide();
    this.reveal(row.name);
    // A generated title is not a name to start from.
    this.editing = { session: row.name, initial: value ?? (row.generated ? row.name : row.label), problem };
    this.focusNext = 'rename-input';
    this.leaving = false;
    vscode.postMessage({ type: 'focusView' });
  }

  private endRename(input: HTMLInputElement, apply: boolean): void {
    const editing = this.editing;
    if (!editing) return;
    const to = input.value.trim();
    this.editing = undefined;
    this.focusNext = `s:${editing.session}`;
    this.focusId = this.focusNext;
    if (!apply || !to || to === editing.initial || to === editing.session) return;
    // The next model moves focus to the renamed row.
    this.focusId = `s:${to}`;
    vscode.postMessage({ type: 'rename', session: editing.session, to });
  }

  private renameField(row: RowView, editing: NonNullable<BerthSessions['editing']>): TemplateResult {
    return html`<input class="rename" id="rename-input" value=${editing.initial} spellcheck="false"
      aria-label=${`New name for ${row.label}`} aria-invalid=${editing.problem ? 'true' : 'false'} aria-describedby="rename-problem"
      @click=${(e: Event) => e.stopPropagation()} @dblclick=${(e: Event) => e.stopPropagation()}
      @input=${(e: Event) => vscode.postMessage({ type: 'validateName', value: (e.target as HTMLInputElement).value })}
      @keydown=${(e: KeyboardEvent) => {
        e.stopPropagation();
        if (e.key === 'Tab') this.leaving = true;
        // Enter that confirms input-method composition is not ours (spec §6).
        if (e.isComposing || e.keyCode === 229) return;
        if (e.key === 'Enter' && !this.editing?.problem) this.endRename(e.target as HTMLInputElement, true);
        else if (e.key === 'Escape') this.endRename(e.target as HTMLInputElement, false);
      }}
      @blur=${(e: Event) => {
        // The window or view losing focus (the first click of a double-click shows the terminal) leaves the field open.
        // Enter and Escape already ended the edit; removing the field blurs it once more.
        if (!this.editing || !document.hasFocus()) return;
        // Only the user leaves the field. A refresh that moves the row blurs it too, and the field takes focus back.
        if (this.leaving) this.endRename(e.target as HTMLInputElement, !this.editing?.problem);
        else { this.focusNext = 'rename-input'; this.requestUpdate(); }
      }} />`;
  }

  private agentMenu(group: GroupView, menu: NonNullable<BerthSessions['menu']>): TemplateResult {
    const close = (focus: boolean) => { this.menu = undefined; if (focus) this.focusNext = `g:${group.cwd}`; };
    const choose = (agent: string) => { close(true); vscode.postMessage({ type: 'newIn', cwd: group.cwd, agent }); };
    return html`<div class="agent-menu" role="group" aria-label=${`Agent for the new session in ${group.label}`}
      @focusout=${(e: FocusEvent) => { if (!(e.relatedTarget instanceof Node && (e.currentTarget as Node).contains(e.relatedTarget))) close(false); }}
      @keydown=${(e: KeyboardEvent) => {
        e.stopPropagation();
        const items = [...(e.currentTarget as HTMLElement).querySelectorAll<HTMLElement>('.menu-item')];
        const index = items.indexOf(document.activeElement as HTMLElement);
        if (e.key === 'Escape') close(true);
        else if (e.key === 'ArrowDown') items[Math.min(items.length - 1, index + 1)]?.focus();
        else if (e.key === 'ArrowUp') items[Math.max(0, index - 1)]?.focus();
        else if (e.key === 'Enter' || e.key === ' ') items[index]?.click();
        else return;
        e.preventDefault();
      }}>
      ${menu.agents.map((agent, index) => html`<div class="row menu-item" role="treeitem" aria-level="2" tabindex="-1" id=${`agent-menu-${index}`}
        aria-label=${`New ${agent.label} session`} @click=${() => choose(agent.id)}>
        <div class="line">${agentIcon(agent.id, this.settings?.agentIcons)}<span class="name">${agent.label}</span><span class="folder">${agent.description}</span></div>
      </div>`)}
    </div>`;
  }

  protected updated(): void {
    const next = this.focusNext && document.getElementById(this.focusNext);
    if (next) {
      this.focusNext = undefined;
      next.focus();
      if (next instanceof HTMLInputElement) next.select();
    }
    const id = this.hover.anchorId;
    if (!id) return;
    const item = this.items().find((entry) => entry.id === id);
    const anchor = document.getElementById(id);
    if (!item || !anchor || item.kind === 'more' || (item.kind === 'group' && 'other' in item.group)) {
      this.hover.update();
      return;
    }
    const data = item.kind === 'card' ? item.row : item.group as GroupView;
    this.hover.update({ anchor, lines: data.hover, settings: this.settings, agent: item.kind === 'card' ? item.row.agent : '' });
  }

  disconnectedCallback(): void {
    super.disconnectedCallback();
    this.hover.dispose();
  }

  private save(): void {
    vscode.setState({ collapsed: [...this.collapsed], scrollTop: window.scrollY });
  }

  /** Visible items in display order, for keyboard navigation. */
  private items(): Item[] {
    if (!this.model) return [];
    const out: Item[] = [];
    const query = this.filter?.trim().toLowerCase();
    if (query) {
      // Every match shows, whatever is folded or behind Show more (spec §6).
      const matches = (row: RowView) => [row.label, row.name, row.subtitle, ...row.hover.map(line => line.full ?? line.text)].join('\n').toLowerCase().includes(query);
      const tree = this.model.tree;
      const all: (GroupView | Other)[] = [
        ...(tree.pinned.length ? [{ cwd: PINNED, label: 'Pinned', rows: tree.pinned, other: true as const, icon: 'pinned' }] : []),
        ...tree.groups,
        ...(tree.unmanaged.length ? [{ cwd: OTHER, label: 'Other tmux sessions', rows: tree.unmanaged, other: true as const }] : []),
      ];
      for (const group of all) {
        const rows = group.rows.filter(matches);
        if (!rows.length) continue;
        out.push({ id: `g:${group.cwd}`, kind: 'group', group });
        for (const row of rows) out.push({ id: `s:${row.name}`, kind: 'card', row, level: 2, group: group.cwd });
      }
      return out;
    }
    const { tree, flatten } = this.model;
    const groups: (GroupView | Other)[] = flatten ? [] : [...tree.groups];
    if (flatten) this.limited(out, TOP, tree.groups[0].rows, 1);
    if (tree.pinned.length) {
      // Pinned sessions sit above the folders, all of them shown (spec §6).
      const group: Other = { cwd: PINNED, label: 'Pinned', rows: tree.pinned, other: true, icon: 'pinned' };
      out.push({ id: `g:${PINNED}`, kind: 'group', group });
      if (!this.collapsed.has(PINNED)) for (const row of tree.pinned) out.push({ id: `s:${row.name}`, kind: 'card', row, level: 2, group: PINNED });
    }
    if (tree.unmanaged.length) groups.push({ cwd: OTHER, label: 'Other tmux sessions', rows: tree.unmanaged, other: true });
    for (const group of groups) {
      out.push({ id: `g:${group.cwd}`, kind: 'group', group });
      if (!this.collapsed.has(group.cwd)) this.limited(out, group.cwd, group.rows, 2, group.cwd);
    }
    return out;
  }

  /** A group's first rows, then Show more carrying any hidden waiting or unread mark. */
  private limited(out: Item[], key: string, rows: RowView[], level: number, group?: string): void {
    const limit = this.shown.get(key) ?? FIRST_ROWS;
    for (const row of rows.slice(0, limit)) out.push({ id: `s:${row.name}`, kind: 'card', row, level, group });
    const hidden = rows.slice(limit);
    if (!hidden.length) return;
    const attention = hidden.some((r) => r.attention === 'waiting') ? 'waiting' : hidden.some((r) => r.attention === 'unread') ? 'unread' : '';
    out.push({ id: `m:${key}`, kind: 'more', key, level, group, attention });
  }

  /** The drop line: above a group's header, or below its last visible row. */
  private dropLine(items: Item[]): { id: string; mark: string } | undefined {
    if (!this.drop) return undefined;
    const start = items.findIndex((item) => item.id === `g:${this.drop!.cwd}`);
    if (start < 0) return undefined;
    if (!this.drop.after) return { id: items[start].id, mark: 'drop-before' };
    let end = start;
    while (items[end + 1]?.kind !== 'group' && (items[end + 1] as { group?: string } | undefined)?.group === this.drop.cwd) end++;
    return { id: items[end].id, mark: 'drop-after' };
  }

  render(): TemplateResult {
    const items = this.items();
    const focus = this.focusId && items.some((i) => i.id === this.focusId) ? this.focusId : items[0]?.id;
    const line = this.dropLine(items);
    const mark = (id: string) => (line?.id === id ? line.mark : '');
    return html`
      ${this.rows().length ? html`<input class="filter" type="search" placeholder="Filter sessions" aria-label="Filter sessions" .value=${this.filter ?? ''}
        @input=${(e: Event) => { this.hover.hide(); this.filter = (e.target as HTMLInputElement).value; }}
        @keydown=${(e: KeyboardEvent) => {
          if (e.isComposing || e.keyCode === 229) return;
          if (e.key === 'Escape' && this.filter) { this.filter = ''; e.stopPropagation(); }
          else if (e.key === 'ArrowDown' && items[0]) { e.preventDefault(); document.getElementById(items[0].id)?.focus(); }
        }} />` : nothing}
      ${this.filter?.trim() && !items.length ? html`<div class="empty" role="status"><p>No sessions match.</p></div>` : nothing}
      <div class="list" role="tree" aria-label="Agent sessions" @keydown=${(e: KeyboardEvent) => this.key(e, items)}
        @dragover=${(e: DragEvent) => this.dragOver(e, items)} @drop=${(e: DragEvent) => this.dropGroup(e)}
        @dragleave=${(e: DragEvent) => { if (!(e.relatedTarget instanceof Node && (e.currentTarget as Node).contains(e.relatedTarget))) this.drop = undefined; }}>
        ${repeat(items, (item) => item.id, (item) => (item.kind === 'group'
          ? html`${this.groupRow(item.group, item.id === focus, mark(item.id))}${this.menu?.cwd === item.group.cwd && !('other' in item.group) ? this.agentMenu(item.group, this.menu) : nothing}`
          : item.kind === 'more'
            ? this.moreRow(item, item.id === focus, mark(item.id))
            : this.card(item.row, item.level, item.id === focus, mark(item.id))))}
      </div>
      ${items.length === 0 && this.model && !this.filter?.trim() ? html`
        <div class="empty">
          <p>No sessions yet.</p>
          <button class="view-action" @click=${() => vscode.postMessage({ type: 'new' })}>New Session</button>
        </div>` : nothing}
      ${this.error && !this.model ? html`
        <div class="view-error" role="alert">
          <p>${this.error}</p>
          <button class="view-action" @click=${() => vscode.postMessage({ type: 'retry' })}>Retry</button>
        </div>` : nothing}
      ${this.error && this.model && this.error !== this.dismissed ? html`
        <div class="view-notice" role="alert" title=${this.error}>
          <span class="text">Could not refresh. Showing the last session list.</span>
          <button class="view-action" @click=${() => vscode.postMessage({ type: 'retry' })}>Retry</button>
          <button class="notice-close" aria-label="Dismiss" title="Dismiss" @click=${() => { this.dismissed = this.error; }}>${codicon('close')}</button>
        </div>` : nothing}`;
  }

  private groupRow(group: GroupView | Other, focused: boolean, dropMark: string): TemplateResult {
    const open = !this.collapsed.has(group.cwd);
    const other = 'other' in group;
    const attention = !open && !other ? group.attention : '';
    const context: MenuContext = other ? {} : { webviewSection: 'group', groupCwd: group.cwd };
    const icon = other ? group.icon ?? 'terminal' : PLACE_ICON[group.place];
    const family = other ? undefined : group.family;
    return html`<div
      class="row group ${other ? '' : group.place} ${family ? 'family' : ''} ${attention ? `attention-${attention}` : ''} ${dropMark}"
      style=${family ? `--family: var(--vscode-charts-${FAMILY_COLOURS[family.colour % FAMILY_COLOURS.length]})` : ''}
      id=${`g:${group.cwd}`}
      draggable=${other ? 'false' : 'true'}
      @dragstart=${(e: DragEvent) => {
        if (other || !e.dataTransfer) return;
        this.dragging = group.cwd;
        this.hover.hide();
        e.dataTransfer.effectAllowed = 'move';
        e.dataTransfer.setData(GROUP_MIME, group.cwd);
      }}
      @dragend=${() => { this.dragging = undefined; this.drop = undefined; }}
      role="treeitem"
      aria-level="1"
      aria-expanded=${open ? 'true' : 'false'}
      aria-label=${`${group.label}${attention ? `, ${attention === 'waiting' ? 'a session is waiting for you' : 'unread'}` : ''}`}
      tabindex=${focused ? 0 : -1}
      data-vscode-context=${JSON.stringify(context)}
      @click=${() => this.toggle(group.cwd)}
      @focus=${(e: FocusEvent) => {
        this.focusId = `g:${group.cwd}`;
        if (!other && this.hover.keyboardFocused(e.currentTarget as HTMLElement)) this.hover.schedule(e.currentTarget as HTMLElement, group.hover, this.settings);
      }}
      @mousemove=${(e: MouseEvent) => !other && this.hover.schedule(e.currentTarget as HTMLElement, group.hover, this.settings, '', e)}
      @mouseenter=${(e: MouseEvent) => !other && this.hover.schedule(e.currentTarget as HTMLElement, group.hover, this.settings, '', e)}
      @mouseleave=${(e: MouseEvent) => this.hover.leave(e.currentTarget as HTMLElement)}
    >
      <span class="twistie codicon codicon-chevron-${open ? 'down' : 'right'}"></span>
      ${family && !family.root ? nothing : html`<span class="icon codicon codicon-${icon}"></span>`}
      ${family ? html`<span class="family-tile ${family.root ? 'root' : ''}" aria-hidden="true">${family.letters}</span>` : nothing}
      <span class="name">${group.label}</span>
      ${'branch' in group && group.branch ? html`<span class="group-branch" role="img" aria-label=${`Current worktree branch: ${group.branch}`}>
        <i class="codicon codicon-git-branch" aria-hidden="true"></i><span class="branch-name">${group.branch}</span>
      </span>` : nothing}
      ${attention ? html`<span class="badge">${attention === 'waiting' ? '!' : codicon('pass-filled')}</span>` : nothing}
      ${other
        ? nothing
        : html`<span
            class="action codicon codicon-add"
            role="button"
            title="New Session Here"
            aria-label=${`New session in ${group.label}`}
            @click=${(e: MouseEvent) => {
              e.stopPropagation();
              vscode.postMessage({ type: 'newIn', cwd: group.cwd });
            }}
          ></span>`}
    </div>`;
  }

  private card(row: RowView, level: number, focused: boolean, dropMark: string): TemplateResult {
    const context: MenuContext = { webviewSection: 'session', session: row.name, berthItem: row.contextValue };
    const selected = this.selectedSession === row.name;
    const editing = this.editing?.session === row.name ? this.editing : undefined;
    const offer = this.offer?.session === row.name ? this.offer : undefined;
    const words = [row.label, row.pinned ? 'pinned' : '', row.folder ? `in ${row.folder}` : '', row.reminder ? 'reminder pending' : '', row.hooksSilent ? 'hooks not reporting' : '', row.sharedWith?.length ? 'agent session shared' : '', row.hover.find(line => line.kind === 'title')?.sub, row.agent ? `${STATE_WORDS[row.icon]}` : STATE_WORDS.unmanaged, row.subtitle, row.details, row.active ? 'Active terminal' : ''].filter(Boolean).join(', ');
    return html`<div
      class="row card ${dropMark} level-${level} state-${row.icon} ${row.attention ? `attention-${row.attention}` : ''} ${selected ? 'selected' : ''} ${row.active ? 'terminal-active' : ''}"
      id=${`s:${row.name}`}
      role="treeitem"
      aria-level=${level}
      aria-selected=${selected ? 'true' : 'false'}
      aria-label=${words}
      tabindex=${focused ? 0 : -1}
      data-vscode-context=${JSON.stringify(context)}
      @click=${() => this.show(row.name)}
      @dblclick=${() => this.startRename(row)}
      @focus=${(e: FocusEvent) => {
        this.focusId = `s:${row.name}`;
        if (this.hover.keyboardFocused(e.currentTarget as HTMLElement)) this.hover.schedule(e.currentTarget as HTMLElement, row.hover, this.settings, row.agent);
      }}
      @mousemove=${(e: MouseEvent) => !this.editing && this.hover.schedule(e.currentTarget as HTMLElement, row.hover, this.settings, row.agent, e)}
      @mouseenter=${(e: MouseEvent) => !this.editing && this.hover.schedule(e.currentTarget as HTMLElement, row.hover, this.settings, row.agent, e)}
      @mouseleave=${(e: MouseEvent) => this.hover.leave(e.currentTarget as HTMLElement)}
    >
      <div class="line title">
        ${agentIcon(row.agent, this.settings?.agentIcons)}
        ${editing ? this.renameField(row, editing) : html`<span class=${row.generated ? 'name generated' : 'name'}>${row.label}</span>`}
        ${row.folder ? html`<span class="folder">${row.folder}</span>` : nothing}
        <span class="activity-slot">${row.badge ? html`<span class="badge" role="img" aria-label=${STATE_WORDS[row.icon]}>${row.icon === 'working' ? codicon(WORKING_ICON) : row.attention === 'unread' ? codicon('pass-filled') : row.badge}</span>` : nothing}</span>
        ${row.reminder ? html`<span class="pin-mark codicon codicon-clock" role="img" aria-label="Reminder pending"></span>` : nothing}
        ${row.hooksSilent || row.sharedWith?.length ? html`<span class="warn-mark codicon codicon-warning" role="img" aria-label=${[
          row.hooksSilent ? "This session's hooks are not reporting" : '',
          row.sharedWith?.length ? `Agent session also open in ${row.sharedWith.join(', ')}` : ''].filter(Boolean).join('; ')}></span>` : nothing}
        ${this.settings?.details && row.details ? html`
          <span class=${`details${row.location.additional ? ' multiple-connections' : ''}`} role="img" aria-label=${row.details}>
            ${hostIcon(row.location.icon, row.location.hostApplication, this.settings?.hostIcons, row.location.currentWindow)}
          </span>` : nothing}
      </div>
      ${editing?.problem ? html`<div class="rename-problem" id="rename-problem" role="alert">${editing.problem}</div>` : nothing}
      ${row.subtitle ? html`
        <div class="line supporting"><span class="subtitle ${row.subtitleKind}">${row.subtitle}</span></div>` : nothing}
      ${offer ? html`<div class="offer" role="status" @click=${(e: Event) => e.stopPropagation()} @dblclick=${(e: Event) => e.stopPropagation()} @keydown=${(e: Event) => e.stopPropagation()}>
        <span class="text">${offer.text}</span>
        <button class="view-action" @click=${() => { this.offer = undefined; vscode.postMessage({ type: 'acceptOffer', session: row.name }); }}>${offer.action}</button>
        <button class="notice-close" aria-label="Dismiss" title="Dismiss" @click=${() => { this.offer = undefined; }}>${codicon('close')}</button>
      </div>` : nothing}
    </div>`;
  }

  private moreRow(item: Extract<Item, { kind: 'more' }>, focused: boolean, dropMark: string): TemplateResult {
    const words = `Show more${item.attention === 'waiting' ? ', a hidden session is waiting for you' : item.attention === 'unread' ? ', a hidden session is unread' : ''}`;
    return html`<div
      class="row more level-${item.level} ${item.attention ? `attention-${item.attention}` : ''} ${dropMark}"
      id=${item.id}
      role="treeitem"
      aria-level=${item.level}
      aria-label=${words}
      tabindex=${focused ? 0 : -1}
      @click=${() => this.showMore(item.key)}
      @focus=${() => { this.focusId = item.id; }}
    >
      <div class="line"><span class="name">Show more</span>${item.attention
        ? html`<span class="badge">${item.attention === 'waiting' ? '!' : codicon('pass-filled')}</span>` : nothing}</div>
    </div>`;
  }

  private showMore(key: string): void {
    this.hover.hide();
    this.shown.set(key, (this.shown.get(key) ?? FIRST_ROWS) + MORE_ROWS);
    this.requestUpdate();
  }

  private toggle(cwd: string, open?: boolean): void {
    this.hover.hide();
    const isOpen = !this.collapsed.has(cwd);
    if (open === isOpen) return;
    // Collapsing returns the group to its first rows (spec §6, Show more).
    if (isOpen) { this.collapsed.add(cwd); this.shown.delete(cwd); }
    else this.collapsed.delete(cwd);
    this.save();
    this.requestUpdate();
  }

  private show(session: string): void {
    this.selectedSession = session;
    this.hover.hide();
    vscode.postMessage({ type: 'show', session });
  }

  /** A header takes the group before or after it by pointer half; a session places it after its group. */
  private dragOver(e: DragEvent, items: Item[]): void {
    if (!this.dragging) return;
    const row = (e.target as HTMLElement | null)?.closest<HTMLElement>('.row');
    const item = row && items.find((i) => i.id === row.id);
    const cwd = item?.kind === 'group' ? item.group.cwd : item?.group;
    if (!row || !cwd || cwd === OTHER || cwd === PINNED || cwd === this.dragging) { this.drop = undefined; return; }
    e.preventDefault();
    if (e.dataTransfer) e.dataTransfer.dropEffect = 'move';
    const box = row.getBoundingClientRect();
    const after = item?.kind !== 'group' || e.clientY > box.top + box.height / 2;
    if (this.drop?.cwd !== cwd || this.drop.after !== after) this.drop = { cwd, after };
  }

  private dropGroup(e: DragEvent): void {
    const cwd = this.dragging, target = this.drop;
    this.dragging = undefined;
    this.drop = undefined;
    if (!cwd || !target) return;
    e.preventDefault();
    vscode.postMessage({ type: 'moveGroup', cwd, target: target.cwd, after: target.after });
  }

  private key(e: KeyboardEvent, items: Item[]): void {
    if (e.key === 'Escape') return;
    if (e.key === 'Tab' && !e.shiftKey && this.hover.focus()) {
      e.preventDefault();
      return;
    }
    this.hover.hide();
    const index = Math.max(0, items.findIndex((i) => i.id === this.focusId));
    const item = items[index];
    const move = (to: number) => {
      const target = items[Math.min(items.length - 1, Math.max(0, to))];
      if (!target) return;
      this.focusId = target.id;
      void this.updateComplete.then(() => document.getElementById(target.id)?.focus());
    };
    if (e.altKey && (e.key === 'ArrowUp' || e.key === 'ArrowDown') && item?.kind === 'group' && !('other' in item.group)) {
      // Alt+Up/Down moves a focused folder group, as VS Code moves lines.
      vscode.postMessage({ type: 'shiftGroup', cwd: item.group.cwd, delta: e.key === 'ArrowUp' ? -1 : 1 });
      e.preventDefault();
      return;
    }
    switch (e.key) {
      case 'ArrowDown': move(index + 1); break;
      case 'ArrowUp': move(index - 1); break;
      case 'Home': move(0); break;
      case 'End': move(items.length - 1); break;
      case 'Enter':
      case ' ':
        if (item?.kind === 'card') this.show(item.row.name);
        else if (item?.kind === 'more') this.showMore(item.key);
        else if (item) this.toggle(item.group.cwd);
        break;
      case 'F2':
        if (item?.kind === 'card') this.startRename(item.row);
        break;
      case 'ArrowRight':
        if (item?.kind === 'group') this.toggle(item.group.cwd, true);
        break;
      case 'ArrowLeft':
        if (item?.kind === 'group') this.toggle(item.group.cwd, false);
        else if (item?.level === 2) move(items.slice(0, index).map((i) => i.kind).lastIndexOf('group'));
        break;
      default:
        return;
    }
    e.preventDefault();
  }
}

customElements.define('berth-sessions', BerthSessions);
