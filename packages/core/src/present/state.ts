import type { Context } from '../context.js';
import { withLock } from '../restore/lock.js';
import { formatFields, readFields } from '../tmux/fields.js';
import { closeSync, constants, openSync, writeSync } from 'node:fs';
import type { Tmux } from '../tmux/client.js';

/**
 * Show a session's agent state on every terminal attached to it (spec §6, §7.4).
 *
 * Sequences are written straight to each client's tty, past tmux, so the
 * outer terminal sees them. Which ones depends on the terminal, read from
 * tmux's client_termtype:
 * - iTerm2: its session status record (OSC 21337) — a status word iTerm2
 *   ranks panes by, a dot, and a detail text;
 * - others (VS Code's xterm.js among them): OSC 9;4 progress and an OSC 2
 *   title. VS Code shows state through the title (`${sequence}`); terminals
 *   that draw OSC 9;4 natively also show the progress.
 */

const GLYPH: Record<string, string> = { working: '●', waiting: '◐', done: '✓' };
const PROGRESS: Record<string, string> = { working: '3', waiting: '4', done: '0' };
// The status is the state word alone: iTerm2 ranks panes by it (spec §7.4).
const ITERM_COLOUR: Record<string, string> = { working: '#4f8fe6', waiting: '#ebaa28', done: '#50b464', error: '#e05252' };

const OSC = '\x1b]';
const ST = '\x07';

/**
 * Write to a client's terminal without ever waiting for it (spec §4.2.2): a
 * terminal nobody reads would otherwise hold the caller, and the state lock
 * with it, for as long as it stays unread. What does not fit is dropped.
 */
export function writeTty(tty: string, text: string): void {
  const fd = openSync(tty, constants.O_WRONLY | constants.O_APPEND | constants.O_NONBLOCK | constants.O_NOCTTY);
  try {
    writeSync(fd, text);
  } finally {
    closeSync(fd);
  }
}

export function isIterm2(termtype: string): boolean {
  return /^iTerm2\b/i.test(termtype);
}

/** iTerm2's status fields may not contain the sequence separators. */
function statusText(text: string): string {
  return text.replace(/[;\x07\x1b]/g, ' ').trim().slice(0, 80);
}

export function sequencesFor(state: string, session: string, iterm2: boolean, note = ''): string {
  if (iterm2) {
    const colour = ITERM_COLOUR[state];
    if (!colour) return `${OSC}21337;indicator=;status=;status-color=;detail=${ST}`;
    const detail = state === 'waiting' || state === 'error' ? statusText(note) : '';
    // The dot alone reads as working to an iTerm2 that does not know the word (spec §7.4).
    const dot = state === 'working' || state === 'waiting' ? colour : '';
    return `${OSC}21337;indicator=${dot};status=${state};status-color=${colour};detail=${detail}${ST}`;
  }
  const glyph = GLYPH[state];
  return `${OSC}9;4;${PROGRESS[state] ?? '0'};0${ST}${OSC}2;${glyph ? `${glyph} ` : ''}${session}${ST}`;
}

/** Server option remembering that Berth wrote an iTerm2 status to this tty: a detached client has no terminal type (spec §7.4). */
export function statusFlag(tty: string): string {
  return `@berth_iterm2_${tty.replace(/[^A-Za-z0-9]/g, '_')}`;
}

export interface Client {
  tty: string;
  termtype: string;
}

export function clientsOf(tmux: Tmux, session: string): Client[] {
  const result = tmux.run(['list-clients', '-t', `=${session}`, '-F', formatFields(['client_tty', 'client_termtype'])], true);
  if (!result.ok) return [];
  return readFields(result.stdout, 2).map(([tty, termtype]) => ({ tty, termtype }));
}

export interface PresentOptions {
  note?: string;
  clients?: Client[];
}

/** Write the state to each attached terminal; failures are ignored (best effort). */
export function presentState(tmux: Tmux, session: string, state: string, options: PresentOptions = {}): number {
  const clients = options.clients ?? clientsOf(tmux, session);
  const iterm2 = clients.some((client) => isIterm2(client.termtype));
  // A kept failed pane is an error whatever state was last reported (spec §7.4).
  const exited = iterm2 ? tmux.paneExit(session) : undefined;
  let written = 0;
  for (const client of clients) {
    try {
      const shown = exited && isIterm2(client.termtype) ? sequencesFor('error', session, true, exited) : sequencesFor(state, session, isIterm2(client.termtype), options.note ?? '');
      writeTty(client.tty, shown);
      if (isIterm2(client.termtype)) tmux.run(['set-option', '-g', statusFlag(client.tty), '1'], true);
      written++;
    } catch {
      // A client that went away or a tty we cannot write is not an error.
    }
  }
  // A session titled by an earlier Berth still puts the state glyph in iTerm2's title.
  if (iterm2) tmux.setTitle(session);
  return written;
}

/** Attachment must not replay an inventory state older than a hook or acknowledgement. */
export function presentCurrentState(ctx: Context, session: string): void {
  withLock(ctx.config.stateDir, () => {
    const live = ctx.tmux.listSessions().find((row) => row.name === session);
    if (live) presentState(ctx.tmux, session, live.meta.state ?? '', { note: live.meta.note });
  }, 3000);
}
