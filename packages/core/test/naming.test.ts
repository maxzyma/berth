import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { createServer, type Socket } from 'node:net';
import { join } from 'node:path';
import { renameCommand, setCodexThreadName } from '../src/agents/naming.js';
import { handleHook, type HookReply } from '../src/agents/hooks.js';
import { captureProfile } from '../src/agents/profile.js';
import { getAdapter } from '../src/agents/registry.js';
import { create, followTitle, list, rename, sendAgentLine, stamp } from '../src/registry/sessions.js';
import { sandbox, waitFor } from './helpers.js';
import { shellQuote } from '../src/shell.js';

type Reply = (request: { id?: number; method?: string; params?: Record<string, unknown> }) => object | undefined;

/** A stand-in for the Codex daemon's WebSocket control socket, at a short path like Codex's own. */
async function fakeDaemon(t: TestContext, reply: Reply): Promise<{ path: string; requests: { method?: string; params?: Record<string, unknown> }[] }> {
  const path = `/tmp/berth-test-${randomBytes(4).toString('hex')}.sock`;
  const requests: { method?: string; params?: Record<string, unknown> }[] = [];
  const server = createServer((socket: Socket) => {
    let buffer = Buffer.alloc(0), upgraded = false;
    socket.on('data', (chunk) => {
      buffer = Buffer.concat([buffer, chunk]);
      if (!upgraded) {
        const end = buffer.indexOf('\r\n\r\n');
        if (end < 0) return;
        const key = /Sec-WebSocket-Key: (\S+)/i.exec(buffer.subarray(0, end).toString())?.[1] ?? '';
        const accept = createHash('sha1').update(`${key}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`).digest('base64');
        socket.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`);
        upgraded = true;
        buffer = buffer.subarray(end + 4);
      }
      while (buffer.length >= 6) {
        const length = buffer[1] & 0x7f;
        const offset = length === 126 ? 4 : 2;
        const size = length === 126 ? buffer.readUInt16BE(2) : length;
        if (buffer.length < offset + 4 + size) return;
        const mask = buffer.subarray(offset, offset + 4);
        const payload = buffer.subarray(offset + 4, offset + 4 + size).map((byte, index) => byte ^ mask[index % 4]);
        buffer = buffer.subarray(offset + 4 + size);
        const request = JSON.parse(Buffer.from(payload).toString('utf8'));
        requests.push(request);
        const response = reply(request);
        if (response) {
          const data = Buffer.from(JSON.stringify(response));
          socket.write(Buffer.concat([Buffer.from([0x81, data.length < 126 ? data.length : 126]),
            data.length < 126 ? Buffer.alloc(0) : Buffer.from([data.length >> 8, data.length & 0xff]), data]));
        }
      }
    });
  });
  await new Promise<void>((resolve) => server.listen(path, resolve));
  t.after(() => { server.close(); rmSync(path, { force: true }); });
  return { path, requests };
}

const codexReplies: Reply = (request) => request.id === undefined ? undefined
  : { id: request.id, result: request.method === 'thread/name/set' && request.params?.threadId === 'missing' ? undefined : {},
    ...(request.params?.threadId === 'missing' ? { error: { message: 'thread not found' } } : {}) };

test('Codex protocol naming sends thread/name/set after initialization and reports failures', async (t) => {
  const daemon = await fakeDaemon(t, codexReplies);
  assert.equal(await setCodexThreadName(daemon.path, 'thread-1', '前端 重构'), true);
  assert.deepEqual(daemon.requests.map((request) => request.method), ['initialize', 'initialized', 'thread/name/set']);
  assert.deepEqual(daemon.requests[2].params, { threadId: 'thread-1', name: '前端 重构' });
  assert.equal(await setCodexThreadName(daemon.path, 'missing', 'x'), false);
  assert.equal(await setCodexThreadName('/tmp/berth-test-absent.sock', 'thread-1', 'x'), false);
  const silent = await fakeDaemon(t, () => undefined);
  assert.equal(await setCodexThreadName(silent.path, 'thread-1', 'x', 200), false);
});

test('rename gives a bound Codex session the new name through its running service only', async (t) => {
  const daemon = await fakeDaemon(t, codexReplies);
  const sb = sandbox(t);
  const home = join(sb.root, 'codex-home');
  mkdirSync(join(home, 'app-server-control'), { recursive: true });
  symlinkSync(daemon.path, join(home, 'app-server-control', 'app-server-control.sock'));
  sb.env.CODEX_HOME = home;
  const ctx = sb.ctx();
  create(ctx, { agent: 'shell', cwd: sb.root, name: 'before' });
  ctx.tmux.setMeta('before', { agent: 'codex' });
  stamp(ctx, 'before', { agentSessionId: 'thread-1' });
  assert.equal(captureProfile('codex', sb.env).environment.CODEX_HOME, home);
  rename(ctx, 'before', '任务乙');
  await waitFor(() => daemon.requests.find((request) => request.method === 'thread/name/set'), 'thread name request');
  assert.deepEqual(daemon.requests.find((request) => request.method === 'thread/name/set')?.params, { threadId: 'thread-1', name: '任务乙' });

  const claude = sandbox(t), claudeCtx = claude.ctx();
  create(claudeCtx, { agent: 'shell', cwd: claude.root, name: 'plain' });
  claudeCtx.tmux.setMeta('plain', { agent: 'claude' });
  stamp(claudeCtx, 'plain', { agentSessionId: 'claude-1' });
  const before = daemon.requests.length;
  rename(claudeCtx, 'plain', 'renamed');
  assert.equal(daemon.requests.length, before, 'agents without protocol naming are not contacted');
});

test('binding a Codex session keeps the title the agent generates', async (t) => {
  const daemon = await fakeDaemon(t, codexReplies);
  const sb = sandbox(t), ctx = sb.ctx();
  const home = join(sb.root, 'codex-home');
  mkdirSync(join(home, 'app-server-control'), { recursive: true });
  symlinkSync(daemon.path, join(home, 'app-server-control', 'app-server-control.sock'));
  ctx.tmux.newSession('project-2', sb.root, 'sleep 3600');
  ctx.tmux.setMeta('project-2', { agent: 'codex', cwd: sb.root });
  const socket = sb.tmux('display-message', '-p', '-t', '=project-2:', '#{socket_path}').trim();
  const pane = sb.tmux('display-message', '-p', '-t', '=project-2:', '#{pane_id}').trim();
  handleHook('codex', 'SessionStart', JSON.stringify({ session_id: 'thread-9' }), { ...sb.env, CODEX_HOME: home, TMUX: `${socket},1,0`, TMUX_PANE: pane });
  assert.equal(ctx.tmux.listSessions()[0].meta.agentSessionId, 'thread-9');
  assert.deepEqual(daemon.requests, [], 'a default folder name never replaces the title Codex generates');
});

test('Claude takes a pending rename from its next prompt hook, once, without its terminal', (t) => {
  const sb = sandbox(t), ctx = sb.ctx();
  ctx.tmux.newSession('before', sb.root, 'sleep 3600');
  ctx.tmux.setMeta('before', { agent: 'claude', cwd: sb.root });
  rename(ctx, 'before', '任务乙');
  assert.equal(ctx.tmux.listSessions()[0].meta.nameSync, 'before');
  const socket = sb.tmux('display-message', '-p', '-t', '=任务乙:', '#{socket_path}').trim();
  const pane = sb.tmux('display-message', '-p', '-t', '=任务乙:', '#{pane_id}').trim();
  const env = { ...sb.env, TMUX: `${socket},1,0`, TMUX_PANE: pane };
  const compact: HookReply = {};
  handleHook('claude', 'SessionStart', JSON.stringify({ session_id: 'c-1', source: 'compact' }), env, compact);
  assert.deepEqual(compact, {}, 'a compaction start applies no title');
  const first: HookReply = {};
  handleHook('claude', 'UserPromptSubmit', JSON.stringify({ session_id: 'c-1', prompt: 'hi', session_title: 'before' }), env, first);
  assert.deepEqual(first, { sessionTitle: '任务乙' });
  assert.equal(ctx.tmux.listSessions()[0].meta.nameSync ?? '', '');
  const later: HookReply = {};
  handleHook('claude', 'UserPromptSubmit', JSON.stringify({ session_id: 'c-1', prompt: 'again', session_title: 'my own' }), env, later);
  assert.deepEqual(later, {}, 'a title the user sets in Claude afterwards is left alone');
});

test('a Codex rename made while its service is down is delivered by the next Codex hook', async (t) => {
  const sb = sandbox(t);
  const home = join(sb.root, 'codex-home');
  mkdirSync(join(home, 'app-server-control'), { recursive: true });
  sb.env.CODEX_HOME = home;
  const ctx = sb.ctx();
  ctx.tmux.newSession('before', sb.root, 'sleep 3600');
  ctx.tmux.setMeta('before', { agent: 'codex', cwd: sb.root });
  stamp(ctx, 'before', { agentSessionId: 'thread-5' });
  rename(ctx, 'before', 'after');
  await new Promise((resolve) => setTimeout(resolve, 50));
  assert.equal(ctx.tmux.listSessions()[0].meta.nameSync, 'before', 'still pending without a running service');
  const daemon = await fakeDaemon(t, codexReplies);
  symlinkSync(daemon.path, join(home, 'app-server-control', 'app-server-control.sock'));
  const socket = sb.tmux('display-message', '-p', '-t', '=after:', '#{socket_path}').trim();
  const pane = sb.tmux('display-message', '-p', '-t', '=after:', '#{pane_id}').trim();
  handleHook('codex', 'UserPromptSubmit', JSON.stringify({ session_id: 'thread-5', prompt: 'hi' }), { ...sb.env, TMUX: `${socket},1,0`, TMUX_PANE: pane });
  await waitFor(() => (ctx.tmux.listSessions()[0].meta.nameSync ?? '') === '', 'pending rename delivered');
  assert.deepEqual(daemon.requests.find((request) => request.method === 'thread/name/set')?.params, { threadId: 'thread-5', name: 'after' });
});

test('Qoder takes a pending rename only from UserPromptSubmit, and resumes by ID alone', (t) => {
  const sb = sandbox(t), ctx = sb.ctx();
  ctx.tmux.newSession('before', sb.root, 'sleep 3600');
  ctx.tmux.setMeta('before', { agent: 'qoder', cwd: sb.root });
  rename(ctx, 'before', 'after');
  const socket = sb.tmux('display-message', '-p', '-t', '=after:', '#{socket_path}').trim();
  const pane = sb.tmux('display-message', '-p', '-t', '=after:', '#{pane_id}').trim();
  const env = { ...sb.env, TMUX: `${socket},1,0`, TMUX_PANE: pane };
  const start: HookReply = {};
  handleHook('qoder', 'SessionStart', JSON.stringify({ session_id: 'q-1', source: 'startup' }), env, start);
  assert.deepEqual(start, {}, 'Qoder applies titles from UserPromptSubmit only');
  const prompt: HookReply = {};
  handleHook('qoder', 'UserPromptSubmit', JSON.stringify({ session_id: 'q-1', prompt: 'hi' }), env, prompt);
  assert.deepEqual(prompt, { sessionTitle: 'after' });
  assert.doesNotMatch(getAdapter('qoder')!.resume!, /\{name\}/);
});

test('command naming is offered only to agents without a terminal-free path, from the verified version', () => {
  assert.equal(renameCommand('kimi', '2.5.2', '前端'), '/title 前端');
  assert.equal(renameCommand('kimi', '2.10.0', 'x'), '/title x');
  assert.equal(renameCommand('kimi', '0.31.1', 'x'), undefined, 'older than the verified version');
  assert.equal(renameCommand('kimi', '2.5.2-beta.1', 'x'), undefined, 'an unparseable version is not assumed');
  assert.equal(renameCommand('kimi', undefined, 'x'), undefined);
  assert.equal(renameCommand('kimi', '2.5.2', '名'.repeat(201)), undefined, 'longer than the command accepts');
  assert.equal(renameCommand('copilot', '1.0.107', 'job'), '/rename job');
  assert.equal(renameCommand('copilot', '1.0.106', 'job'), undefined);
  for (const agent of ['claude', 'codex', 'qoder', 'opencode', 'antigravity', 'cursor', 'shell']) {
    assert.equal(renameCommand(agent, '99.0.0', 'x'), undefined, `${agent} uses another path or none`);
  }
});

test('a confirmed command goes only to the verified agent pane and never while it is busy', async (t) => {
  const { sessionProducers } = await import('../src/registry/discover.js');
  const sb = sandbox(t), ctx = sb.ctx(), script = join(sb.root, 'kimi'), typed = join(sb.root, 'typed.txt');
  writeFileSync(script, `process.stdin.on('data', (d) => require('fs').appendFileSync(${JSON.stringify(typed)}, d));`);
  ctx.tmux.newSession('agent', sb.root, `${shellQuote(process.execPath)} ${shellQuote(script)}`);
  sb.tmux('split-window', '-t', '=agent:', 'sleep 3600');
  await waitFor(() => sessionProducers(ctx, 'agent')[0], 'agent process');
  stamp(ctx, 'agent', { state: 'waiting' });
  assert.throws(() => sendAgentLine(ctx, 'agent', 'kimi', '/title 新名'), /busy/);
  stamp(ctx, 'agent', { state: 'done' });
  assert.throws(() => sendAgentLine(ctx, 'agent', 'copilot', '/rename 新名'), /No single copilot/);
  sendAgentLine(ctx, 'agent', 'kimi', '/title 新名');
  await waitFor(() => existsSync(typed) && readFileSync(typed, 'utf8').includes('/title 新名'), 'line typed into the agent pane');
});

test('a managed session takes the name set in its agent, whoever created it; the later naming holds', (t) => {
  const sb = sandbox(t), ctx = sb.ctx();
  const dir = sb.makeDir('proj');
  for (const name of ['proj', 'taken', 'theirs']) {
    ctx.tmux.newSession(name, dir, 'sleep 3600');
    ctx.tmux.setMeta(name, { agent: 'claude', cwd: dir });
  }
  const names = () => ctx.tmux.listSessions().map((s) => s.name).sort();
  const hook = (session: string, event: string, payload: Record<string, unknown>) => {
    const socket = sb.tmux('display-message', '-p', '-t', `=${session}:`, '#{socket_path}').trim();
    const pane = sb.tmux('display-message', '-p', '-t', `=${session}:`, '#{pane_id}').trim();
    const reply: HookReply = {};
    handleHook('claude', event, JSON.stringify(payload), { ...sb.env, TMUX: `${socket},1,0`, TMUX_PANE: pane }, reply);
    return reply;
  };
  hook('proj', 'SessionStart', { session_id: 'c-1', source: 'startup' });
  assert.deepEqual(names(), ['proj', 'taken', 'theirs'], 'no title, no rename');
  hook('theirs', 'UserPromptSubmit', { session_id: 'c-9', prompt: 'hi', session_title: 'renamed inside' });
  assert.deepEqual(names(), ['proj', 'renamed inside', 'taken'], 'a session Berth did not create follows too');

  assert.deepEqual(hook('proj', 'UserPromptSubmit', { session_id: 'c-1', prompt: 'hi', session_title: 'v1.2: taken' }), {});
  assert.deepEqual(names(), ['renamed inside', 'taken', 'v1-2- taken'], 'what tmux refuses is replaced');
  hook('v1-2- taken', 'UserPromptSubmit', { session_id: 'c-1', prompt: 'hi', session_title: 'taken' });
  assert.deepEqual(names(), ['renamed inside', 'taken', 'taken-2'], 'a name in use is numbered');
  hook('taken-2', 'UserPromptSubmit', { session_id: 'c-1', prompt: 'again', session_title: 'taken' });
  assert.deepEqual(names(), ['renamed inside', 'taken', 'taken-2'], 'a numbered name already follows');

  rename(ctx, 'taken-2', 'from-berth');
  assert.deepEqual(hook('from-berth', 'UserPromptSubmit', { session_id: 'c-1', prompt: 'x', session_title: 'set later inside' }), {}, 'the pending rename is dropped');
  assert.deepEqual(names(), ['renamed inside', 'set later inside', 'taken']);

  // Binding another agent session needs a verified producer; the live check covers that path.
  assert.equal(followTitle(ctx, 'set later inside', '', dir), 'proj', 'an agent session without a title returns the default name');
});

test('behind the release switch a row carries the label and an identity that outlasts its name (spec §4.4)', (t) => {
  const sb = sandbox(t);
  const home = sb.env.HOME!;
  const cwd = sb.makeDir('work');
  assert.equal(sb.cli('new', 'claude', '--cwd', cwd).status, 0);
  const id = '0f0e0d0c-0b0a-4908-8706-050403020100';
  sb.ctx().tmux.setMeta('work', { agentSessionId: id, profile: JSON.stringify({ environment: { HOME: home } }) });
  const dir = join(home, '.claude', 'projects', cwd.replace(/[^A-Za-z0-9]/g, '-'));
  mkdirSync(dir, { recursive: true });
  const transcript = (...records: object[]) => writeFileSync(join(dir, `${id}.jsonl`), records.map((r) => `${JSON.stringify(r)}\n`).join(''));
  const row = (unified: boolean) => {
    sb.env.BERTH_UNIFIED_NAMES = unified ? '1' : '0';
    return list(sb.ctx()).find((r) => r.id === sid)!;
  };
  const sid = list(sb.ctx())[0].id!;
  assert.match(sid, /^[0-9a-f-]{36}$/, 'a created session has an identity with the switch off too');

  transcript({ type: 'user' });
  assert.deepEqual([row(true).label, row(true).labelGenerated, row(true).stateKey], ['work', undefined, sid], 'no title: the session name');
  transcript({ type: 'ai-title', aiTitle: 'Comparing two sorts', sessionId: id });
  assert.deepEqual([row(true).label, row(true).labelGenerated], ['Comparing two sorts', true], 'a generated title is marked');
  transcript({ type: 'ai-title', aiTitle: 'Comparing two sorts', sessionId: id }, { type: 'custom-title', customTitle: 'sorting', sessionId: id });
  assert.deepEqual([row(true).label, row(true).labelGenerated], ['sorting', undefined], 'a set title wins');
  assert.deepEqual([row(false).label, row(false).stateKey], ['work', 'work'], 'off: the name, as before');
  sb.ctx().tmux.setMeta('work', { nameSync: 'before' });
  assert.equal(row(true).label, 'work', 'a rename the agent has not received yet shows at once');
  sb.ctx().tmux.setMeta('work', { nameSync: '' });

  rename(sb.ctx(), 'work', 'renamed');
  assert.equal(row(true).name, 'renamed', 'the identity outlasts a rename');
  assert.equal(sb.ctx().store.newest()?.sessions.find((s) => s.name === 'renamed')?.sid, sid, 'and is saved for restore');
});
