import { existsSync, mkdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import type { Context } from '../context.js';
import { shellQuote } from '../shell.js';
import { formatLiteral } from '../tmux/fields.js';

const DEFAULT_GRACE_SECONDS = 60;
const SETTLED = '.settled';
/** Slack for the settle step to be scheduled and write. */
const SETTLE_MARGIN_SECONDS = 5;

/** Seconds a closure must be outlived before it counts as on purpose (spec §5.3). */
function graceSeconds(ctx: Context): number {
  const value = ctx.env.BERTH_CLOSURE_GRACE_SECONDS ? Number(ctx.env.BERTH_CLOSURE_GRACE_SECONDS) : NaN;
  return Number.isFinite(value) && value >= 0 ? value : DEFAULT_GRACE_SECONDS;
}

/** Runtime-only closure evidence survives the last session and server disappearing. */
export function watchClosures(ctx: Context): void {
  if (!ctx.tmux.serverRunning()) return;
  const directory = join(ctx.config.stateDir, 'closed');
  const grace = graceSeconds(ctx);
  // The option names the hook's form too, so a running server picks up a changed hook.
  const form = `${directory}#outlived=${grace}`;
  const installed = ctx.tmux.run(['show-option', '-gqv', '@berth_closure_directory'], true).stdout.trim();
  if (installed === form) return;
  mkdirSync(directory, { recursive: true });
  const marker = `${formatLiteral(directory)}/#{start_time}-#{pid}-#{hook_session}`;
  // A closure settles only if its server outlives it: a shutdown or a killed server ends the sessions together.
  const command = `: > ${shellQuote(marker)}; (sleep ${grace} && kill -0 #{pid} && : > ${shellQuote(marker + SETTLED)}) >/dev/null 2>&1 &`;
  try {
    ctx.tmux.run(['set-hook', '-g', 'session-closed[98]', `run-shell ${shellQuote(command)}`]);
    ctx.tmux.run(['set-option', '-g', '@berth_closure_directory', form]);
  } catch (error) {
    if (ctx.tmux.serverRunning()) throw error;
  }
}

export type Closure = 'none' | 'settling' | 'settled';

/**
 * How far a session's closure counts as on purpose. `settling` hides it and
 * holds recovery without giving up its record; an unsettled closure whose
 * server has ended belonged to that ending and is `none`.
 */
export function closure(ctx: Context, session: { serverStart?: string; sessionId?: string }): Closure {
  if (!session.serverStart || !session.sessionId) return 'none';
  const marker = join(ctx.config.stateDir, 'closed', `${session.serverStart}-${session.sessionId}`);
  if (existsSync(marker + SETTLED)) return 'settled';
  let age: number;
  try { age = Date.now() - statSync(marker).mtimeMs; }
  catch { return 'none'; }
  if (serverOwnerAlive(ctx, session.serverStart)) return 'settling';
  // The settle step tests its server once, as the grace ends: only around then can an ended server's closure still settle.
  const grace = graceSeconds(ctx) * 1000;
  return age >= grace && age < grace + SETTLE_MARGIN_SECONDS * 1000 ? 'settling' : 'none';
}

export function wasClosed(ctx: Context, session: { serverStart?: string; sessionId?: string }): boolean {
  return closure(ctx, session) !== 'none';
}

/** A still-running owner can finish its closure hook before recovery is considered. */
export function serverOwnerAlive(ctx: Context, serverStart: string | undefined): boolean {
  if (!serverStart) return false;
  const current = ctx.tmux.run(['display-message', '-p', '#{start_time}-#{pid}'], true);
  return current.ok && current.stdout.trim() === serverStart;
}
