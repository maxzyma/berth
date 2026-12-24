import { withLock } from '../restore/lock.js';
import { createHash } from 'node:crypto';
import { profileEnvironment, readProfile } from '../agents/profile.js';
import type { Context } from '../context.js';
import { stamp } from '../registry/sessions.js';
import { clientsOf, isIterm2, presentState, sequencesFor, statusFlag, writeTty } from './state.js';
import { hookHint, hookStatus } from '../agents/hooks.js';
import { adoptDiscovered } from '../snapshot/take.js';
import { formatFields, readFields } from '../tmux/fields.js';

/** iTerm2 user variable naming the session a pane shows (spec §7.3). */
export const PANE_VARIABLE = 'berthSession';
/** iTerm2 user variable naming the tmux server that pane's client attached to, as `<start>-<pid>` (spec §7.3). */
export const SERVER_VARIABLE = 'berthServer';
/** iTerm2 user variable holding the Berth session ID of the session a pane shows (spec §4.4, §7.3). */
export const SESSION_ID_VARIABLE = 'berthSessionId';

export function setUserVar(name: string, value: string): string {
  return `\x1b]1337;SetUserVar=${name}=${Buffer.from(value).toString('base64')}\x07`;
}

export interface AttachedClient {
  session: string;
  tty: string;
  termtype: string;
}

function namedClient(ctx: Context, name: string): AttachedClient | undefined {
  const result = ctx.tmux.run(['list-clients', '-F', formatFields(['client_name', 'session_name', 'client_tty', 'client_termtype'])], true);
  if (!result.ok) return undefined;
  const found = readFields(result.stdout, 4).find(([clientName]) => clientName === name);
  if (!found) return undefined;
  const [, session, tty, termtype] = found;
  return { session, tty, termtype };
}

/** Terminal identification may arrive after client-attached; never hold the state lock while waiting. */
export function clientAttachedWhenReady(ctx: Context, name: string): void {
  if (!name) return;
  const deadline = Date.now() + 5000;
  for (;;) {
    const client = namedClient(ctx, name);
    if (!client) return;
    if (client.termtype || Date.now() >= deadline) break;
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 50);
  }
  clientAttached(ctx, { name });
}

/**
 * A client attached to a session, or switched to one (tmux hooks
 * client-attached / client-session-changed). For iTerm2 the pane is marked
 * with the session's name and the session's origin becomes iterm2; every
 * client is shown the session's current state.
 */
export function clientAttached(ctx: Context, client: AttachedClient | { name: string }): void {
  withLock(ctx.config.stateDir, () => {
    if (!('name' in client)) return attachCurrentClient(ctx, client);
    if (!client.name) return;
    const found = namedClient(ctx, client.name);
    if (found) attachCurrentClient(ctx, found);
  }, 3000);
}

function attachCurrentClient(ctx: Context, event: AttachedClient): void {
  const current = clientsOf(ctx.tmux, event.session).find((client) => client.tty === event.tty);
  if (!current) return;
  const client = { ...current, session: event.session };
  // Discovery serves unmanaged sessions. Reattaching managed ones, as every
  // editor terminal does on reload, needs none and must not queue on the lock.
  const known = ctx.tmux.listSessions().find((s) => s.name === client.session);
  if (!known?.meta.agent) adoptDiscovered(ctx);
  const live = known?.meta.agent ? known : ctx.tmux.listSessions().find((s) => s.name === client.session);
  if (!live?.meta.agent) {
    // The pane left an agent session for this one: its status no longer describes what it shows.
    if (isIterm2(client.termtype)) clearStatus(ctx, client.tty);
    return;
  }
  if (isIterm2(client.termtype)) {
    try {
      markPane(ctx, client.tty, client.session, live.meta.sid);
    } catch {
      // The client went away; nothing to mark.
    }
    if (live.meta.origin !== 'iterm2') stamp(ctx, client.session, { origin: 'iterm2' });
  }
  presentState(ctx.tmux, client.session, live.meta.state ?? '', { note: live.meta.note, clients: [{ tty: client.tty, termtype: client.termtype }] });
  if (live.meta.origin !== 'vscode') hintHooksOnce(ctx, live.meta.agent, client.tty, live.meta.profile);
}

/**
 * Write the pane variables to every iTerm2 client that is attached now:
 * clients attached under an earlier Berth carry only what that version wrote.
 * Nothing attached, so origin, status and hints are left as they are.
 * Best effort: the next attachment marks whatever this could not.
 */
export function markAttachedClients(ctx: Context): number {
  try {
    return withLock(ctx.config.stateDir, () => {
      const result = ctx.tmux.run(['list-clients', '-F', formatFields(['client_name', 'session_name', 'client_tty', 'client_termtype'])], true);
      if (!result.ok) return 0;
      const sessions = ctx.tmux.listSessions();
      let marked = 0;
      for (const [, session, tty, termtype] of readFields(result.stdout, 4)) {
        const live = sessions.find((s) => s.name === session);
        if (!live?.meta.agent || !isIterm2(termtype)) continue;
        try {
          markPane(ctx, tty, session, live.meta.sid);
          marked += 1;
        } catch {
          // The client went away.
        }
      }
      return marked;
    }, 3000);
  } catch {
    return 0;
  }
}

function markPane(ctx: Context, tty: string, session: string, sid: string | undefined): void {
  const server = ctx.tmux.run(['display-message', '-p', '#{start_time}-#{pid}'], true);
  writeTty(tty, setUserVar(PANE_VARIABLE, session) + setUserVar(SERVER_VARIABLE, server.ok ? server.stdout.trim() : '')
    + setUserVar(SESSION_ID_VARIABLE, sid ?? ''));
}

/** Clear the iTerm2 status Berth wrote to `tty`; other ttys are not Berth's to clear. */
function clearStatus(ctx: Context, tty: string): void {
  const flag = statusFlag(tty);
  if (!ctx.tmux.run(['show-option', '-gqv', flag], true).stdout.trim()) return;
  ctx.tmux.run(['set-option', '-gu', flag], true);
  try {
    writeTty(tty, sequencesFor('', '', true));
  } catch {
    // The pane closed with its client.
  }
}

/** A client detached (tmux hook client-detached): its pane no longer shows the session. */
export function clientDetached(ctx: Context, tty: string): void {
  if (!tty) return;
  withLock(ctx.config.stateDir, () => {
    const clients = ctx.tmux.run(['list-clients', '-F', formatFields(['client_tty'])], true);
    // Attached again already: that attachment wrote the pane's status.
    if (clients.ok && readFields(clients.stdout, 1).some(([attached]) => attached === tty)) return;
    clearStatus(ctx, tty);
  }, 3000);
}

const HINT_SECONDS = 10;

/**
 * Terminals other than VS Code (which asks in its own UI) get the hooks hint
 * in tmux's status line, once per agent per tmux server.
 */
function hintHooksOnce(ctx: Context, agent: string, tty: string, rawProfile?: string): void {
  const profile = readProfile(agent, rawProfile);
  if (!profile || hookStatus(agent, profileEnvironment(agent, profile, ctx.env)) !== 'missing') return;
  const key = createHash('sha256').update(JSON.stringify(profile.environment)).digest('hex').slice(0, 12);
  const flag = `@berth_hinted_${agent}_${key}`;
  if (ctx.tmux.run(['show-option', '-gqv', flag], true).stdout.trim()) return;
  ctx.tmux.run(['set-option', '-g', flag, '1'], true);
  ctx.tmux.run(['display-message', '-c', tty, '-d', String(HINT_SECONDS * 1000), hookHint(agent)], true);
}
