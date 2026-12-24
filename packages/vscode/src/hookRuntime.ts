/** Persistent hook runtime: independent of npm prefixes and extension version directories. */
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

/** Where hooks installed by this extension find its Berth. */
export function hookRuntimePath(storage: string): string {
  return join(storage, 'hooks', 'cli.mjs');
}

/** Whether the hooks already run this extension's Berth. */
export function hookRuntimeCurrent(bundle: string, storage: string): boolean {
  const target = hookRuntimePath(storage);
  return existsSync(target) && readFileSync(target).equals(readFileSync(bundle));
}

export function prepareHookRuntime(bundle: string, storage: string): string {
  const target = hookRuntimePath(storage);
  const content = readFileSync(bundle);
  if (hookRuntimeCurrent(bundle, storage)) return target;
  mkdirSync(join(storage, 'hooks'), { recursive: true });
  const temporary = `${target}.${randomUUID()}.tmp`;
  try {
    writeFileSync(temporary, content);
    renameSync(temporary, target);
  } finally {
    rmSync(temporary, { force: true });
  }
  return target;
}

const run = promisify(execFile);
let installation: Promise<unknown> = Promise.resolve();

/** Serialize the shared runtime refresh and installer without blocking editor events. */
export function installBundledHooks(
  bundle: string,
  storage: string,
  agent: string,
  env: NodeJS.ProcessEnv = process.env,
  action: 'install' | 'upgrade' = 'install',
): Promise<{ ok: boolean; detail: string }> {
  const execute = async () => {
    try {
      const cli = prepareHookRuntime(bundle, storage);
      const result = await run(process.execPath, [cli, 'hooks', action, agent], {
        env: { ...env, ELECTRON_RUN_AS_NODE: '1' }, encoding: 'utf8',
        timeout: 30_000, killSignal: 'SIGKILL', maxBuffer: 1024 * 1024,
      });
      return { ok: true, detail: result.stdout.trim().split('\n').pop() ?? '' };
    } catch (error) {
      const failure = error as Error & { stderr?: string; killed?: boolean };
      return { ok: false, detail: failure.killed ? 'Hook installer exceeded its execution or output limit.'
        : failure.stderr?.trim() || failure.message };
    }
  };
  const result = installation.then(execute, execute);
  installation = result;
  return result;
}

/**
 * Refresh the runtime; when that replaced an earlier one, the returned promise
 * marks the clients attached under it as this one does (spec §7.3).
 */
export function refreshHookRuntime(bundle: string, storage: string): (env?: NodeJS.ProcessEnv) => Promise<boolean> {
  const replaced = existsSync(hookRuntimePath(storage)) && !hookRuntimeCurrent(bundle, storage);
  const cli = prepareHookRuntime(bundle, storage);
  return async (env = process.env) => {
    if (!replaced) return false;
    await run(process.execPath, [cli, 'attached', '--all'], {
      env: { ...env, ELECTRON_RUN_AS_NODE: '1' }, timeout: 30_000, killSignal: 'SIGKILL',
    });
    return true;
  };
}
