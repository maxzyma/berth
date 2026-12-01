/**
 * Test isolation (implementation §5): every test gets its own tmux server on a
 * `berth-test-*` socket, its own HOME / XDG dirs, and stand-in agents. The
 * user's tmux server, agent configuration and editor settings are never touched.
 */
import { spawn, spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { TestContext } from 'node:test';
import { createContext, type Context } from '../src/context.js';
import { ADAPTERS } from '../src/agents/registry.js';

export const CLI = resolve(dirname(fileURLToPath(import.meta.url)), '../src/cli/main.js');

// Short shared tmux socket directory: socket paths are limited to ~100 bytes.
const TMUX_DIR = mkdtempSync(join(tmpdir(), 'bt-'));
process.env.TMUX_TMPDIR = TMUX_DIR;
delete process.env.TMUX;
delete process.env.TMUX_PANE;

const STANDIN = `#!/bin/sh
# Stand-in agent: record arguments, then wait like an interactive CLI.
out="$1"; shift
printf '%s\\n' "$@" > "$out"
[ -n "$BERTH_STANDIN_EXIT" ] && exit 0
exec sleep 3600
`;

export interface Sandbox {
  root: string;
  env: Record<string, string>;
  socket: string;
  argvDir: string;
  ctx: () => Context;
  cli: (...args: string[]) => { status: number; stdout: string; stderr: string };
  cliAsync: (...args: string[]) => Promise<{ status: number; stdout: string }>;
  tmux: (...args: string[]) => string;
  argv: (session: string) => string[] | undefined;
  makeDir: (name: string) => string;
}

function agentConfig(standin: string, argvDir: string, overrides: Record<string, { launch?: string; resume?: string }>): string {
  const lines: string[] = [];
  for (const adapter of ADAPTERS) {
    if (adapter.id === 'shell') continue;
    const custom = overrides[adapter.id] ?? {};
    const launch = custom.launch ?? `${standin} ${argvDir}/{name} ${adapter.id} launch {args}`;
    const resume = custom.resume ?? `${standin} ${argvDir}/{name} ${adapter.id} resume {conversation} {args}`;
    lines.push(`[agents.${adapter.id}]`, `launch = ${JSON.stringify(launch)}`, `resume = ${JSON.stringify(resume)}`, '');
  }
  return lines.join('\n');
}

export function sandbox(t: TestContext, overrides: Record<string, { launch?: string; resume?: string }> = {}): Sandbox {
  const root = mkdtempSync(join(tmpdir(), 'berth-test-'));
  const socket = `berth-test-${process.pid}-${Math.random().toString(36).slice(2, 8)}`;
  const argvDir = join(root, 'argv');
  mkdirSync(argvDir, { recursive: true });
  mkdirSync(join(root, 'config', 'berth'), { recursive: true });
  const standin = join(root, 'standin.sh');
  writeFileSync(standin, STANDIN);
  chmodSync(standin, 0o755);
  writeFileSync(join(root, 'config', 'berth', 'config.toml'), agentConfig(standin, argvDir, overrides));
  const env: Record<string, string> = {
    ...(process.env as Record<string, string>),
    HOME: join(root, 'home'),
    XDG_CONFIG_HOME: join(root, 'config'),
    XDG_STATE_HOME: join(root, 'state'),
    XDG_DATA_HOME: join(root, 'data'),
    BERTH_TMUX_SOCKET: socket,
    TMUX_TMPDIR: TMUX_DIR,
    // Not the developer's zsh: macOS's /etc/zshrc saves history into HOME on
    // exit, racing the sandbox's removal.
    SHELL: '/bin/sh',
    // Closures settle at once unless a test is about the wait (spec §5.3).
    BERTH_CLOSURE_GRACE_SECONDS: '0',
  };
  for (const key of ['CLAUDE_CONFIG_DIR', 'CODEX_HOME', 'GEMINI_CLI_HOME', 'QODER_CONFIG_DIR', 'COPILOT_HOME', 'KIMI_CODE_HOME',
    'BERTH_CONFIG', 'BERTH_STATE_DIR', 'BERTH_TMUX_SOCKET_PATH', 'BERTH_TMUX', 'BERTH_AUTO_ADOPT']) delete env[key];
  delete env.TMUX;
  delete env.TMUX_PANE;
  mkdirSync(env.HOME, { recursive: true });
  if (!socket.startsWith('berth-test-')) throw new Error('refusing to run outside a test socket');

  const sb: Sandbox = {
    root,
    env,
    socket,
    argvDir,
    ctx: () => createContext(env),
    cli: (...args) => {
      const r = spawnSync(process.execPath, [CLI, ...args], { env, encoding: 'utf8' });
      return { status: r.status ?? -1, stdout: r.stdout, stderr: r.stderr };
    },
    cliAsync: (...args) =>
      new Promise((done) => {
        const child = spawn(process.execPath, [CLI, ...args], { env });
        let stdout = '';
        child.stdout.on('data', (d) => (stdout += d));
        child.on('close', (status) => done({ status: status ?? -1, stdout }));
      }),
    tmux: (...args) => {
      const r = spawnSync('tmux', ['-L', socket, ...args], { env, encoding: 'utf8' });
      if (r.status !== 0) throw new Error(`tmux ${args.join(' ')}: ${r.stderr}`);
      return r.stdout;
    },
    argv: (session) => {
      const file = join(argvDir, session);
      return existsSync(file) ? readFileSync(file, 'utf8').trimEnd().split('\n') : undefined;
    },
    makeDir: (name) => {
      const dir = join(root, 'work', name);
      mkdirSync(dir, { recursive: true });
      return dir;
    },
  };

  t.after(() => {
    spawnSync('tmux', ['-L', socket, 'kill-server'], { env });
    if (process.env.BERTH_KEEP_SANDBOX) process.stderr.write(`kept sandbox: ${root}\n`);
    else {
      // kill-server fires close hooks whose markers can land after rmSync listed the
      // directory; its own retries do not list again, so remove from the top again.
      for (let attempt = 0; ; attempt += 1) {
        try { rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }); break; }
        catch (error) { if (attempt === 4) throw error; }
      }
    }
  });
  return sb;
}

/** Poll until `check` returns a value, or fail after `timeoutMs`. No fixed sleeps. */
export async function waitFor<T>(check: () => T | undefined | false, what: string, timeoutMs = 5000): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const value = check();
    if (value) return value;
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 25));
  }
}

/** Abrupt server loss, not the orderly kill-server command (which fires close hooks). */
export function killServer(sb: Sandbox): void {
  if (!sb.socket.startsWith('berth-test-')) throw new Error('not a test socket');
  const result = spawnSync('tmux', ['-L', sb.socket, 'display-message', '-p', '#{pid}'], { env: sb.env, encoding: 'utf8' });
  const pid = Number(result.stdout.trim());
  if (result.status !== 0 || !Number.isSafeInteger(pid) || pid <= 1) return;
  process.kill(pid, 'SIGKILL');
  const deadline = Date.now() + 2000;
  while (Date.now() < deadline) {
    try { process.kill(pid, 0); }
    catch { return; }
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 10);
  }
  throw new Error('Test tmux server did not exit');
}
