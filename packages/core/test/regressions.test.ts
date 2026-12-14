/** Regressions found in review (2026-10-28); each test reproduces the failure first seen. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, readFileSync, utimesSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { CLI, killServer, sandbox, waitFor } from './helpers.js';
import type { SessionRow } from '../src/registry/sessions.js';
import { withLock } from '../src/restore/lock.js';

const rows = (sb: ReturnType<typeof sandbox>, env = sb.env) => {
  const r = spawnSync(process.execPath, [CLI, 'ls', '--json'], { env, encoding: 'utf8' });
  return JSON.parse(r.stdout) as SessionRow[];
};

test('R-locale metadata survives a missing locale and newlines in notes', async (t) => {
  const sb = sandbox(t);
  sb.tmux('new-session', '-d', '-s', 'café', '-c', sb.makeDir('loc'), 'sleep 3600');
  sb.cli('adopt', 'café', '--agent', 'claude');
  sb.cli('stamp', '--session', 'café', 'note=line1\nline2');
  const noLocale = { ...sb.env, LANG: '', LC_ALL: '', LC_CTYPE: '' };
  const listed = rows(sb, noLocale);
  assert.deepEqual(listed.map((r) => [r.name, r.managed, r.note]), [['café', true, 'line1\nline2']]);
});

test('R-zsh the iTerm2 attach command survives zsh (no =word expansion)', async (t) => {
  const sb = sandbox(t);
  sb.cli('new', 'claude', '--cwd', sb.makeDir('z'));
  const command = sb.cli('iterm2', 'reattach', 'z').stdout.trim();
  const zsh = spawnSync('zsh', ['-f', '-c', `print -r -- ${command}`], { encoding: 'utf8' });
  assert.equal(zsh.status, 0, zsh.stderr);
  assert.match(zsh.stdout.trim(), / =z$/, 'the target reaches tmux as =z');
});

test('R-hooks session names with quotes reach the hooks intact; state stays per server', async (t) => {
  const sb = sandbox(t);
  sb.tmux('new-session', '-d', '-s', 'boot', 'sleep 3600');
  sb.cli('tmux', 'install');
  const name = "bob's";
  sb.tmux('new-session', '-d', '-s', name, '-c', sb.makeDir('q'), "sh -c 'sleep 1; printf \"\\a\"; sleep 3600'");
  sb.cli('adopt', name, '--agent', 'kimi');
  await waitFor(() => sb.tmux('display-message', '-p', '-t', `=${name}:`, '#{@berth_state}').trim() === 'waiting', 'bell hook ran', 10_000);
  const store = sb.ctx().config.snapshotRoot;
  await waitFor(() => sb.ctx().store.newest()?.sessions.some((s) => s.name === name), 'snapshot in this server state', 10_000);
  assert.ok(sb.ctx().store.root === store);
});

test('R-snapshot new sessions and new agent session ids are snapshotted at once', async (t) => {
  const sb = sandbox(t);
  sb.cli('new', 'claude', '--cwd', sb.makeDir('fresh'));
  sb.cli('stamp', '--session', 'fresh', 'agentSessionId=c-1');
  killServer(sb);
  assert.match(sb.cli('ensure').stdout, /fresh\tresume-requested/, 'restorable without a manual snapshot');
});

test('R-binding Claude transcript titles cannot establish an agent session identity', async (t) => {
  const sb = sandbox(t);
  const dir = sb.makeDir('named.proj');
  sb.cli('new', 'claude', '--cwd', dir, '--name', 'titled');
  const project = join(sb.env.HOME, '.claude', 'projects', dir.replace(/[^A-Za-z0-9]/g, '-'));
  mkdirSync(project, { recursive: true });
  writeFileSync(join(project, 'old-id.jsonl'), `${JSON.stringify({ type: 'custom-title', customTitle: 'titled' })}\n`);
  utimesSync(join(project, 'old-id.jsonl'), new Date(2020, 0, 1), new Date(2020, 0, 1));
  writeFileSync(join(project, 'new-id.jsonl'), `{"type":"user"}\n${JSON.stringify({ type: 'custom-title', customTitle: 'titled' })}\n`);
  writeFileSync(join(project, 'other.jsonl'), `${JSON.stringify({ type: 'custom-title', customTitle: 'someone-else' })}\n`);
  const dirOut = sb.cli('snapshot').stdout.trim();
  const data = JSON.parse(readFileSync(join(dirOut, 'sessions.json'), 'utf8'));
  assert.equal(data.sessions[0].agentSessionId, '', 'a matching title is not producer evidence');
});

test('R-scrollback session names with a slash do not break snapshots', async (t) => {
  const sb = sandbox(t);
  sb.tmux('new-session', '-d', '-s', 'a/b', 'sleep 3600');
  sb.cli('adopt', 'a/b', '--agent', 'codex');
  const r = sb.cli('snapshot');
  assert.equal(r.status, 0, r.stderr);
  assert.ok(sb.cli('show', 'a/b').stdout !== undefined);
  assert.equal(sb.cli('show', 'a/b').status, 0);
});

test('R-lock a lock left without a pid by a crashed owner is taken over', (t) => {
  const sb = sandbox(t);
  const state = join(sb.root, 'lockstate');
  const lock = join(state, 'ensure.lock');
  mkdirSync(lock, { recursive: true });
  const old = new Date(Date.now() - 60_000);
  utimesSync(lock, old, old);
  assert.equal(withLock(state, () => 'ran', 2_000), 'ran');
});

test('R-binding Qoder transcript titles cannot establish an agent session identity', async (t) => {
  const sb = sandbox(t);
  const dir = sb.makeDir('qoder.proj');
  sb.cli('new', 'qoder', '--cwd', dir, '--name', 'qtitled');
  const project = join(sb.env.HOME, '.qoder', 'projects', dir.replace(/\//g, '-'));
  mkdirSync(project, { recursive: true });
  writeFileSync(join(project, 'q-id.jsonl'), `${JSON.stringify({ type: 'custom-title', sessionId: 'q-id', customTitle: 'qtitled' })}\n`);
  const env = { ...sb.env };
  delete env.QODER_CONFIG_DIR;
  const out = spawnSync(process.execPath, [CLI, 'snapshot'], { env, encoding: 'utf8' }).stdout.trim();
  const data = JSON.parse(readFileSync(join(out, 'sessions.json'), 'utf8'));
  assert.equal(data.sessions[0].agentSessionId, '');
});

test('R-termtype a client reporting no terminal type does not make the attach hook fail', async (t) => {
  const sb = sandbox(t);
  sb.cli('new', 'claude', '--cwd', sb.makeDir('tt'));
  const r = sb.cli('attached', '--session', 'tt', '--tty', '/dev/null', '--termtype=');
  assert.equal(r.status, 0, r.stderr);
  sb.tmux('new-session', '-d', '-s', 'boot', 'sleep 3600');
  sb.cli('tmux', 'install');
  const hook = sb.tmux('show-hooks', '-g', 'client-attached');
  assert.match(hook, /--client=#\{q:hook_client\}/);
  assert.match(hook, /\|\| true/);
});

test('R-reboot a session started after a reboot does not erase the sessions waiting to be restored', async (t) => {
  const sb = sandbox(t);
  sb.cli('new', 'claude', '--cwd', sb.makeDir('a'));
  sb.cli('new', 'codex', '--cwd', sb.makeDir('b'));
  sb.cli('stamp', '--session', 'a', 'agentSessionId=conv-a');
  sb.cli('stamp', '--session', 'b', 'agentSessionId=conv-b');
  sb.cli('snapshot');
  killServer(sb); // the reboot: no session-closed hook fires
  sb.cli('new', 'kimi', '--cwd', sb.makeDir('c')); // the user starts something first; its hook snapshots
  const out = sb.cli('ensure').stdout;
  assert.match(out, /a\t/);
  assert.match(out, /b\t/);
  assert.equal(sb.cli('ls', '--json').status, 0);
  const names = (JSON.parse(sb.cli('ls', '--json').stdout) as { name: string; live: boolean }[]).filter((r) => r.live).map((r) => r.name).sort();
  assert.deepEqual(names, ['a', 'b', 'c']);
});

test('R-shutdown agents killed moments before the server ends stay recoverable', async (t) => {
  const sb = sandbox(t);
  sb.env.BERTH_CLOSURE_GRACE_SECONDS = '30'; // the shutdown ends everything long before a closure settles
  sb.cli('new', 'claude', '--cwd', sb.makeDir('a'));
  sb.cli('new', 'claude', '--cwd', sb.makeDir('b'));
  sb.cli('stamp', '--session', 'a', 'agentSessionId=conv-a');
  sb.cli('stamp', '--session', 'b', 'agentSessionId=conv-b');
  sb.cli('snapshot');
  const closed = join(sb.ctx().config.stateDir, 'closed');
  // The shutdown reaches the agent first and it exits cleanly: its session closes while the server still runs.
  sb.tmux('kill-session', '-t', '=a:');
  await waitFor(() => existsSync(closed) && readdirSync(closed).length > 0, 'closure marker');
  sb.cli('snapshot'); // the session-closed hook may still get its snapshot in
  killServer(sb);
  const before = new Date(Date.now() - 3_600_000); // the machine comes back later
  for (const file of readdirSync(closed)) utimesSync(join(closed, file), before, before);
  assert.deepEqual(rows(sb).map((row) => row.name).sort(), ['a', 'b']);
  const out = sb.cli('ensure').stdout;
  assert.match(out, /a\t/);
  assert.match(out, /b\t/);
});

test('R-shutdown a killed server closes its sessions together and none of them ends', async (t) => {
  const sb = sandbox(t);
  sb.env.BERTH_CLOSURE_GRACE_SECONDS = '30';
  sb.cli('new', 'claude', '--cwd', sb.makeDir('a'));
  sb.cli('new', 'claude', '--cwd', sb.makeDir('b'));
  sb.cli('stamp', '--session', 'a', 'agentSessionId=conv-a');
  sb.cli('stamp', '--session', 'b', 'agentSessionId=conv-b');
  sb.cli('snapshot');
  const closed = join(sb.ctx().config.stateDir, 'closed');
  sb.tmux('kill-server'); // orderly: every session-closed hook fires
  const markers = () => (existsSync(closed) ? readdirSync(closed) : []).join();
  let seen = 'pending';
  await waitFor(() => { const now = markers(); const stable = now === seen; seen = now; return stable && !sb.ctx().tmux.serverRunning(); }, 'closure hooks to finish');
  const before = new Date(Date.now() - 3_600_000);
  for (const file of existsSync(closed) ? readdirSync(closed) : []) utimesSync(join(closed, file), before, before);
  const out = sb.cli('ensure').stdout;
  assert.match(out, /a\t/);
  assert.match(out, /b\t/);
});

test('R-exit an agent that fails keeps its session for retry; a clean exit ends it', async (t) => {
  const sb = sandbox(t, { qoder: { launch: 'sh -c "exit 3"' }, kimi: { launch: 'true' } });
  sb.cli('new', 'claude', '--cwd', sb.makeDir('keep'));
  sb.cli('new', 'qoder', '--cwd', sb.makeDir('failed'));
  sb.cli('new', 'kimi', '--cwd', sb.makeDir('clean'));
  await waitFor(() => !rows(sb).some((row) => row.name === 'clean'), 'clean exit ends the session');
  const failed = rows(sb).find((row) => row.name === 'failed');
  assert.equal(failed?.live, true, 'the failed pane keeps its session');
  assert.equal(failed?.recovery, 'failed');
  assert.match(failed?.recoveryDetail ?? '', /status 3/);
});

test('R-reboot a session lost to a restart can be forgotten; one ended in the same server is dropped', async (t) => {
  const sb = sandbox(t);
  sb.cli('new', 'claude', '--cwd', sb.makeDir('keep'));
  sb.cli('new', 'claude', '--cwd', sb.makeDir('drop'));
  sb.cli('new', 'claude', '--cwd', sb.makeDir('ended'));
  sb.tmux('kill-session', '-t', '=ended:'); // ended in this server: not restored
  sb.cli('snapshot');
  killServer(sb);
  sb.cli('new', 'kimi', '--cwd', sb.makeDir('later'));
  assert.equal(sb.cli('forget', 'drop').status, 0);
  assert.notEqual(sb.cli('forget', 'later').status, 0, 'a running session is ended, not forgotten');
  const out = sb.cli('ensure').stdout;
  assert.match(out, /keep\t/);
  assert.doesNotMatch(out, /drop|ended/);
});
