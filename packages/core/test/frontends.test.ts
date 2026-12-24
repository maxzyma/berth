import { clientAttached, clientAttachedWhenReady, clientDetached, markAttachedClients } from '../src/present/attach.js';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { closeSync, constants, existsSync, mkdirSync, openSync, readdirSync, readFileSync, realpathSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { killServer, sandbox, waitFor } from './helpers.js';
import { presentState, sequencesFor } from '../src/present/state.js';
import { iterm2Paths, reattach } from '../src/iterm2/install.js';
import { clearBell } from '../src/registry/sessions.js';
import { shellQuote } from '../src/shell.js';
import { Tmux } from '../src/tmux/client.js';
import { installTmux } from '../src/tmux/install.js';

test('I1 iterm2 install writes only the AutoLaunch script; uninstall removes it', async (t) => {
  const sb = sandbox(t);
  const paths = iterm2Paths(sb.env);
  mkdirSync(join(paths.legacyProfiles, '..'), { recursive: true });
  writeFileSync(paths.legacyProfiles, '{"Profiles":[]}');
  const r = sb.cli('iterm2', 'install');
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stdout.trim(), paths.script);
  assert.match(r.stderr, /shell integration/, 'the requirement is stated at install');
  const script = readFileSync(paths.script, 'utf8');
  assert.equal(sb.cli('doctor').stdout.trim(), 'ok');
  writeFileSync(paths.script, script.replace(/^REVISION = .*\n/m, ''));
  assert.match(sb.cli('doctor').stdout, /iTerm2 integration: its script was written by an earlier Berth/);
  writeFileSync(paths.script, script);
  assert.ok(statSync(paths.script).mode & 0o100, 'script is executable');
  assert.ok(script.includes(process.execPath), 'absolute node path');
  assert.match(script, /"--socket-path",/);
  assert.ok(script.includes(sb.socket));
  assert.match(script, /user\.berthSession/);
  assert.ok(!existsSync(paths.legacyProfiles), 'profiles from earlier versions are removed');
  const compiled = spawnSync('python3', ['-c', 'import ast,sys; ast.parse(open(sys.argv[1]).read())', paths.script], { encoding: 'utf8' });
  assert.equal(compiled.status, 0, compiled.stderr);
  assert.equal(sb.cli('iterm2', 'uninstall').status, 0);
  assert.ok(!existsSync(paths.script));
});

test('I2 an iTerm2 client attaching marks its pane and moves origin; other clients are not marked', async (t) => {
  const sb = sandbox(t);
  sb.cli('new', 'claude', '--cwd', sb.makeDir('m'), '--origin', 'vscode');
  sb.cli('stamp', '--session', 'm', 'state=waiting', 'note=approve rm');
  const tty = (name: string) => {
    const file = join(sb.root, name);
    writeFileSync(file, '');
    return file;
  };
  const attach = (name: string, tty: string, termtype: string) => {
    const ctx = sb.ctx();
    const tmux = new Proxy(ctx.tmux, { get(target, key) {
      if (key === 'run') return (args: string[], allowFailure?: boolean) => args[0] === 'list-clients'
        ? { ok: true, stdout: `${tty}~${termtype}\n`, stderr: '' } : target.run(args, allowFailure);
      const value = Reflect.get(target, key);
      return typeof value === 'function' ? value.bind(target) : value;
    } });
    clientAttached({ ...ctx, tmux }, { session: name, tty, termtype: 'untrusted-event-type' });
  };
  const vscodeTty = tty('vscode-tty');
  attach('m', vscodeTty, 'xterm.js(6.1.0)');
  assert.ok(!readFileSync(vscodeTty, 'utf8').includes('SetUserVar'));
  assert.ok(readFileSync(vscodeTty, 'utf8').includes('9;4;4;0'), 'VS Code client is shown the state');
  assert.equal(sb.tmux('display-message', '-p', '-t', '=m:', '#{@berth_origin}').trim(), 'vscode');

  const itermTty = tty('iterm-tty');
  attach('m', itermTty, 'iTerm2 3.7.0');
  const written = readFileSync(itermTty, 'utf8');
  assert.ok(written.includes(`1337;SetUserVar=berthSession=${Buffer.from('m').toString('base64')}`), 'pane marked');
  const server = sb.tmux('display-message', '-p', '#{start_time}-#{pid}').trim();
  assert.ok(written.includes(`1337;SetUserVar=berthServer=${Buffer.from(server).toString('base64')}`), 'pane records its tmux server');
  assert.ok(written.includes('21337;indicator=#ebaa28;status=waiting;status-color=#ebaa28;detail=approve rm'), 'iTerm2 session status');
  assert.equal(sb.tmux('display-message', '-p', '-t', '=m:', '#{@berth_origin}').trim(), 'iterm2', 'origin follows the attach');

  sb.tmux('new-session', '-d', '-s', 'plain', 'sleep 3600');
  const plainTty = tty('plain-tty');
  attach('plain', plainTty, 'iTerm2 3.7.0');
  assert.equal(readFileSync(plainTty, 'utf8'), '', 'unmanaged sessions are not marked');

  // A pane's status follows what it shows (spec §7.4): only panes Berth wrote to are cleared.
  const CLEAR = '\x1b]21337;indicator=;status=;status-color=;detail=\x07';
  attach('plain', itermTty, 'iTerm2 3.7.0');
  assert.ok(readFileSync(itermTty, 'utf8').endsWith(CLEAR), 'switching to a session without an agent clears the status');
  const second = tty('iterm-tty-2');
  attach('m', second, 'iTerm2 3.7.0');
  const before = readFileSync(vscodeTty, 'utf8');
  for (const gone of [second, second, vscodeTty, plainTty]) clientDetached(sb.ctx(), gone);
  assert.equal(readFileSync(second, 'utf8').split(CLEAR).length, 2, 'a detached pane is cleared once');
  assert.equal(readFileSync(vscodeTty, 'utf8'), before, 'other terminals are left alone');
  assert.equal(readFileSync(plainTty, 'utf8'), '');
  // A pane attached before Berth could mark it is remembered when a status is written to it.
  const early = tty('iterm-tty-early');
  presentState(sb.ctx().tmux, 'm', 'done', { clients: [{ tty: early, termtype: 'iTerm2 3.7.0' }] });
  clientDetached(sb.ctx(), early);
  assert.ok(readFileSync(early, 'utf8').endsWith(CLEAR), 'a status written outside an attach is cleared on detach');

  // An agent that failed and kept its pane is an error whatever state was last reported.
  sb.tmux('set-option', '-w', '-t', '=m:', 'remain-on-exit', 'on');
  sb.tmux('respawn-pane', '-k', '-t', '=m:', 'exit 3');
  await waitFor(() => sb.ctx().tmux.paneExit('m'), 'kept failed pane');
  const failed = tty('iterm-tty-3');
  presentState(sb.ctx().tmux, 'm', 'working', { clients: [{ tty: failed, termtype: 'iTerm2 3.7.0' }, { tty: vscodeTty, termtype: 'xterm.js(6.1.0)' }] });
  assert.ok(readFileSync(failed, 'utf8').includes('21337;indicator=;status=error;status-color=#e05252;detail=status 3'));
  assert.ok(readFileSync(vscodeTty, 'utf8').endsWith('\x1b]9;4;3;0\x07\x1b]2;● m\x07'), 'other terminals keep the reported state');
});

test('I6 reattach after a client ended answers only when the tmux server it used has ended', async (t) => {
  const sb = sandbox(t);
  sb.cli('new', 'claude', '--cwd', sb.makeDir('lost'), '--origin', 'iterm2');
  sb.cli('stamp', '--session', 'lost', 'agentSessionId=l1');
  sb.cli('snapshot');
  const server = sb.tmux('display-message', '-p', '#{start_time}-#{pid}').trim();
  assert.match(server, /^\d+-\d+$/);
  const detached = sb.cli('iterm2', 'reattach', 'lost', '--after-server', server);
  assert.equal(detached.status, 0, detached.stderr);
  assert.equal(detached.stdout.trim(), '', 'that server still runs: the user detached or the session ended');
  for (const invalid of ['', 'soon', '12', '12-']) {
    assert.equal(sb.cli('iterm2', 'reattach', 'lost', '--after-server', invalid).status, 2, `rejects ${JSON.stringify(invalid)}`);
  }
  for (const invalid of ['', 'x', '-1', '1000']) {
    assert.equal(sb.cli('iterm2', 'reattach', 'lost', '--after-server', server, '--client-status', invalid).status, 2, `rejects status ${JSON.stringify(invalid)}`);
  }
  killServer(sb);
  const inOrder = sb.cli('iterm2', 'reattach', 'lost', '--after-server', server, '--client-status', '0');
  assert.equal(inOrder.status, 0, inOrder.stderr);
  assert.equal(inOrder.stdout.trim(), '', 'the client left in order: its session ended, perhaps the last one, taking the server with it');
  assert.ok(!sb.ctx().tmux.hasSession('lost'), 'nothing is rebuilt for a client that left in order');
  const healed = sb.cli('iterm2', 'reattach', 'lost', '--after-server', server, '--client-status', '1');
  assert.equal(healed.status, 0, healed.stderr);
  assert.match(healed.stdout.trim(), /attach-session -t '?=lost'?$/);
  assert.ok(sb.ctx().tmux.hasSession('lost'), 'session rebuilt on the new server');
  const next = sb.tmux('display-message', '-p', '#{start_time}-#{pid}').trim();
  assert.notEqual(next, server);
  assert.match(sb.cli('iterm2', 'reattach', 'lost', '--after-server', server).stdout.trim(), /attach-session/,
    'a second pane of the lost server joins the session another pane rebuilt');
  assert.equal(sb.cli('iterm2', 'reattach', 'lost', '--after-server', next).stdout.trim(), '');
});

test('I6 a pane is offered back at once after an orderly server end, while its closures are unsettled', async (t) => {
  const sb = sandbox(t);
  sb.env.BERTH_CLOSURE_GRACE_SECONDS = '30';
  sb.cli('new', 'claude', '--cwd', sb.makeDir('term'), '--origin', 'iterm2');
  sb.cli('stamp', '--session', 'term', 'agentSessionId=t1');
  sb.cli('snapshot');
  const server = sb.tmux('display-message', '-p', '#{start_time}-#{pid}').trim();
  const closed = join(sb.ctx().config.stateDir, 'closed');
  sb.tmux('kill-server'); // orderly, as on SIGTERM: every session-closed hook writes its marker
  await waitFor(() => existsSync(closed) && readdirSync(closed).length > 0 && !sb.ctx().tmux.serverRunning(), 'closure marker');
  const healed = sb.cli('iterm2', 'reattach', 'term', '--after-server', server);
  assert.equal(healed.status, 0, healed.stderr);
  assert.match(healed.stdout.trim(), /attach-session -t '?=term'?$/);
});

test('I3 reattach rebuilds a missing session and prints the attach command', async (t) => {
  const sb = sandbox(t);
  sb.cli('new', 'claude', '--cwd', sb.makeDir('r'), '--origin', 'iterm2');
  sb.cli('stamp', '--session', 'r', 'agentSessionId=r1');
  sb.cli('snapshot');
  const live = sb.cli('iterm2', 'reattach', 'r');
  assert.match(live.stdout.trim(), new RegExp(`tmux -S .*${sb.socket} attach-session -t '?=r'?$`));
  killServer(sb);
  const healed = sb.cli('iterm2', 'reattach', 'r');
  assert.equal(healed.status, 0, healed.stderr);
  assert.ok(sb.ctx().tmux.hasSession('r'), 'session rebuilt');
  const argv = await waitFor(() => sb.argv('r')?.includes('resume') && sb.argv('r'), 'resumed');
  assert.deepEqual(argv.slice(0, 3), ['claude', 'resume', 'r1']);
  assert.equal(sb.cli('iterm2', 'reattach', 'nowhere').status, 4);
  // A pane marked with a Berth session ID follows that session, not its name (spec §4.4).
  const id = sb.ctx().tmux.listSessions().find((s) => s.name === 'r')?.meta.sid;
  assert.ok(id, 'the managed session has an ID');
  sb.ctx().tmux.run(['rename-session', '-t', '=r', 'renamed']);
  assert.match(sb.cli('iterm2', 'reattach', 'r', '--session-id', id).stdout.trim(), /=renamed'?$/, 'found under its new name');
  sb.cli('new', 'claude', '--cwd', sb.makeDir('other'), '--name', 'r');
  assert.equal(sb.cli('iterm2', 'reattach', 'r', '--session-id', 'not-this-one').status, 4, 'a session that only shares the name is not offered');
  sb.cli('snapshot');
  killServer(sb);
  const again = sb.cli('iterm2', 'reattach', 'r', '--session-id', id);
  assert.match(again.stdout.trim(), /=renamed'?$/, `rebuilt by ID from the snapshot: ${again.stderr}`);
});

test('I3 a configured attach command replaces tmux attach', async (t) => {
  const sb = sandbox(t);
  const conf = join(sb.env.XDG_CONFIG_HOME, 'berth', 'config.toml');
  writeFileSync(conf, `${readFileSync(conf, 'utf8')}\n[iterm2]\nattach = "my-launcher --attach {session}"\n`);
  sb.cli('new', 'claude', '--cwd', sb.makeDir('c'));
  assert.equal(sb.cli('iterm2', 'reattach', 'c').stdout.trim(), 'my-launcher --attach c');
});

test('tmux install adds one managed block and snapshot hooks; uninstall removes only them', async (t) => {
  const sb = sandbox(t);
  const conf = join(sb.env.HOME, '.tmux.conf');
  writeFileSync(conf, 'set -g mouse on\n');
  sb.tmux('new-session', '-d', '-s', 'boot', 'sleep 3600');
  sb.tmux('set-hook', '-g', 'session-created[0]', 'display-message mine');
  assert.equal(sb.cli('tmux', 'install').status, 0);
  assert.equal(sb.cli('tmux', 'install').status, 0);
  const text = readFileSync(conf, 'utf8');
  assert.equal(text.match(/>>> berth >>>/g)?.length, 1);
  assert.ok(text.startsWith('set -g mouse on\n'));
  const hooks = sb.tmux('show-hooks', '-g', 'session-created');
  assert.match(hooks, /session-created\[0\] display-message mine/);
  assert.match(hooks, /session-created\[97\] run-shell -b/);
  assert.match(sb.tmux('show-hooks', '-g', 'client-attached'), /\[97\].*attached --client=/);
  assert.match(sb.tmux('show-hooks', '-g', 'client-session-changed'), /\[97\].*attached --client=/);
  assert.match(sb.tmux('show-hooks', '-g', 'client-detached'), /\[97\].*detached --client=/);
  assert.match(sb.tmux('show-hooks', '-g', 'pane-died'), /\[97\].* present /);

  // A rename triggers a snapshot through the installed hook.
  sb.cli('new', 'claude', '--cwd', sb.makeDir('hooked'));
  sb.tmux('rename-session', '-t', '=hooked', 'hooked2');
  await waitFor(() => sb.ctx().store.newest()?.sessions.some((s) => s.name === 'hooked2'), 'hook-driven snapshot', 10_000);

  assert.equal(sb.cli('tmux', 'uninstall').status, 0);
  assert.equal(readFileSync(conf, 'utf8'), 'set -g mouse on\n');
  const left = sb.tmux('show-hooks', '-g', 'session-created');
  assert.match(left, /display-message mine/);
  assert.doesNotMatch(left, /\[97\]/);
});

test('I4 state sequences: OSC 9;4 and title for most terminals, OSC 21337 status for iTerm2', () => {
  const plain = sequencesFor('working', 'web', false);
  assert.ok(plain.includes('\x1b]9;4;3;0\x07'));
  assert.ok(plain.includes('\x1b]2;● web\x07'));
  assert.ok(!plain.includes('21337'));
  const waiting = sequencesFor('waiting', 'web', true, 'needs; approval');
  assert.equal(waiting, '\x1b]21337;indicator=#ebaa28;status=waiting;status-color=#ebaa28;detail=needs  approval\x07');
  assert.equal(sequencesFor('done', 'web', true, 'stale note'), '\x1b]21337;indicator=;status=done;status-color=#50b464;detail=\x07');
  assert.equal(sequencesFor('', 'web', true), '\x1b]21337;indicator=;status=;status-color=;detail=\x07');
  for (const seq of [waiting, sequencesFor('working', 'web', true)]) {
    assert.ok(!/1337;SetBadgeFormat|6;1;bg|\]9;4;|\]9;[^4]/.test(seq), 'no badge, colour, progress or notification for iTerm2');
  }
});

test('I4 presentState writes to each attached client and ignores ones that are gone', (t) => {
  const sb = sandbox(t);
  const ttys = join(sb.root, 'ttys');
  mkdirSync(ttys);
  const vscode = join(ttys, 'vscode');
  const iterm = join(ttys, 'iterm');
  writeFileSync(vscode, '');
  writeFileSync(iterm, '');
  const tmux = new Tmux({ bin: 'tmux', socket: sb.socket });
  const written = presentState(tmux, 'web', 'done', {
    clients: [
      { tty: vscode, termtype: 'xterm.js(6.1.0)' },
      { tty: iterm, termtype: 'iTerm2 3.7.0' },
      { tty: join(ttys, 'missing', 'tty'), termtype: '' },
    ],
  });
  assert.equal(written, 2);
  assert.ok(readFileSync(vscode, 'utf8').includes('9;4;0;0'));
  assert.ok(readFileSync(iterm, 'utf8').includes('21337;indicator=;status=done;status-color=#50b464'));
});

test('C14 a terminal bell marks agents without hooks as waiting; hooked agents and seen sessions are left alone', async (t) => {
  const sb = sandbox(t);
  sb.tmux('new-session', '-d', '-s', 'boot', 'sleep 3600');
  assert.equal(sb.cli('tmux', 'install').status, 0);
  const ring = (name: string, agent: string, automatic = true) => {
    const gate = join(sb.root, `${name}.ring`);
    const script = `while [ ! -f ${shellQuote(gate)} ]; do sleep 0.02; done; printf '\\a'; sleep 3600`;
    sb.tmux('new-session', '-d', '-s', name, '-c', sb.makeDir(name), automatic ? `sh -c ${shellQuote(script)}` : 'sleep 3600');
    assert.equal(sb.cli('adopt', name, '--agent', agent).status, 0);
    if (automatic) writeFileSync(gate, 'ready');
  };
  const meta = (name: string) => sb.tmux('display-message', '-p', '-t', `=${name}:`, '#{@berth_state}|#{@berth_note}').trim();

  ring('quiet', 'kimi');
  await waitFor(() => meta('quiet') === 'waiting|bell', 'bell marks kimi waiting', 10_000);

  assert.equal(sb.cli('hooks', 'install', 'claude').status, 0);
  // Issue the hooked bell synchronously after binding; a timed bell can win the setup race.
  ring('hooked', 'claude', false);
  assert.equal(sb.cli('stamp', '--session', 'hooked', 'agentSessionId=hooked-id').status, 0, 'explicit binding records the selected profile');
  assert.equal(sb.cli('bell', '--session', 'hooked').status, 0);
  assert.equal(meta('hooked'), '|', 'an agent with hooks keeps its hook-driven state');

  clearBell(sb.ctx(), 'quiet');
  assert.equal(meta('quiet'), '|', 'seeing the session clears a bell-raised waiting');
});


test('CR79 stale attachment events do not mark a departed client or change origin', (t) => {
  const sb = sandbox(t);
  sb.cli('new', 'shell', '--name', 'old', '--cwd', sb.root, '--origin', 'vscode');
  const tty = join(sb.root, 'departed-tty');
  writeFileSync(tty, 'unchanged');
  sb.cli('attached', '--session', 'old', '--tty', tty, '--termtype', 'iTerm2 3.7.0');
  assert.equal(readFileSync(tty, 'utf8'), 'unchanged');
  assert.equal(sb.tmux('display-message', '-p', '-t', '=old:', '#{@berth_origin}').trim(), 'vscode');
});

test('CR79 a delayed event cannot reclaim origin after a real client switches sessions', async (t) => {
  const sb = sandbox(t), ctx = sb.ctx();
  for (const name of ['old', 'current']) sb.cli('new', 'shell', '--name', name, '--cwd', sb.root, '--origin', 'vscode');
  const client = spawn('tmux', ['-L', sb.socket, '-C', 'attach-session', '-t', '=old'], {
    env: sb.env, stdio: ['pipe', 'ignore', 'ignore'],
  });
  t.after(() => client.kill());
  const connected = () => sb.tmux('list-clients', '-t', '=old', '-F', '#{client_name}').trim();
  const name = await waitFor(connected, 'control client attachment');
  const tty = sb.tmux('list-clients', '-t', '=old', '-F', '#{client_tty}').trim();
  sb.tmux('switch-client', '-c', name, '-t', '=current');
  await waitFor(() => !connected(), 'client switch');
  clientAttached(ctx, { session: 'old', tty, termtype: 'iTerm2 3.7.0' });
  assert.equal(sb.tmux('display-message', '-p', '-t', '=old:', '#{@berth_origin}').trim(), 'vscode');
});

test('I2 hook client identity selects its own session instead of the current client', (t) => {
  const sb = sandbox(t);
  {
    for (const name of ['one', 'two']) sb.cli('new', 'shell', '--name', name, '--cwd', sb.makeDir(name));
    const first = join(sb.root, 'first-tty');
    const second = join(sb.root, 'second-tty');
    writeFileSync(first, '');
    writeFileSync(second, '');
    const ctx = sb.ctx();
    let lookups = 0;
    const tmux = new Proxy(ctx.tmux, { get(target, key) {
      if (key === 'run') return (args: string[], allowFailure?: boolean) => {
        if (args[0] !== 'list-clients') return target.run(args, allowFailure);
        const output = args.includes('-t')
          ? `${args[args.indexOf('-t') + 1] === '=one' ? first : second}~iTerm2 3.7.0\n`
          : `client-two~two~${second}~iTerm2 3.7.0\nclient-one~one~${first}~${++lookups === 1 ? '' : 'iTerm2 3.7.0'}\n`;
        return { ok: true, stdout: output, stderr: '' };
      };
      const value = Reflect.get(target, key);
      return typeof value === 'function' ? value.bind(target) : value;
    } });
    clientAttachedWhenReady({ ...ctx, tmux }, 'client-one');
    assert.ok(lookups >= 3, 'late terminal identification is rechecked under the lock');
    assert.match(readFileSync(first, 'utf8'), /SetUserVar=berthSession=b25l/);
    assert.equal(readFileSync(second, 'utf8'), '');
    const before = readFileSync(first, 'utf8');
    clientAttached({ ...ctx, tmux }, { name: 'vanished-client' });
    assert.equal(readFileSync(first, 'utf8'), before);
    assert.equal(readFileSync(second, 'utf8'), '');
  }
});


test('I2 clients attached before an upgrade are marked without attaching again', (t) => {
  const sb = sandbox(t);
  for (const name of ['one', 'two', 'editor']) sb.cli('new', 'shell', '--name', name, '--cwd', sb.makeDir(name), '--origin', 'vscode');
  const ttys = { one: join(sb.root, 'one-tty'), two: join(sb.root, 'two-tty'), editor: join(sb.root, 'editor-tty') };
  for (const tty of Object.values(ttys)) writeFileSync(tty, '');
  const ctx = sb.ctx();
  const listing = (output: string) => new Proxy(ctx.tmux, { get(target, key) {
    if (key === 'run') return (args: string[], allowFailure?: boolean) => {
      if (args[0] !== 'list-clients') return target.run(args, allowFailure);
      if (!output) throw new Error('tmux unavailable');
      return { ok: true, stdout: output, stderr: '' };
    };
    const value = Reflect.get(target, key);
    return typeof value === 'function' ? value.bind(target) : value;
  } });
  const clients = `c1~one~${ttys.one}~iTerm2 3.7.0\nc2~two~${ttys.two}~iTerm2 3.7.0\nc3~editor~${ttys.editor}~xterm.js(6.1.0)\n`
    + `c4~unmanaged~${join(sb.root, 'no-tty')}~iTerm2 3.7.0\nc5~one~${join(sb.root, 'missing', 'tty')}~iTerm2 3.7.0\n`;
  assert.equal(markAttachedClients({ ...ctx, tmux: listing(clients) }), 2);
  for (const name of ['one', 'two'] as const) {
    assert.match(readFileSync(ttys[name], 'utf8'), /SetUserVar=berthSession=.*SetUserVar=berthServer=.*SetUserVar=berthSessionId=/s);
    assert.equal(sb.tmux('display-message', '-p', '-t', `=${name}:`, '#{@berth_origin}').trim(), 'vscode', 'nothing attached: origin stays');
  }
  assert.equal(readFileSync(ttys.editor, 'utf8'), '', 'only iTerm2 panes carry the variables');
  assert.equal(markAttachedClients({ ...ctx, tmux: listing('') }), 0, 'an unavailable tmux does not fail the installer');
  assert.equal(sb.cli('attached', '--all').status, 0, 'no client attached is not an error');
});

test('I3 automatic reattachment defers only clients from the startup tty snapshot', (t) => {
  const sb = sandbox(t);
  assert.equal(sb.cli('new', 'shell', '--name', 'guard', '--cwd', sb.makeDir('guard')).status, 0);
  const ctx = sb.ctx();
  const tmux = new Proxy(ctx.tmux, { get(target, key) {
    if (key === 'run') return (args: string[], allowFailure?: boolean) => args[0] === 'list-clients'
      ? { ok: true, stdout: '/dev/ttys-live~iTerm2 3.7.0\n', stderr: '' } : target.run(args, allowFailure);
    const value = Reflect.get(target, key);
    return typeof value === 'function' ? value.bind(target) : value;
  } });
  const tools = { node: process.execPath, cli: '/cli', tmux: '/tmux' };
  assert.equal(reattach({ ...ctx, tmux }, tools, 'guard', ['/dev/ttys-live']), '');
  assert.match(reattach({ ...ctx, tmux }, tools, 'guard', ['/dev/other']), /attach-session/);
  assert.match(reattach({ ...ctx, tmux }, tools, 'guard'), /attach-session/, 'manual attachment remains available');
  assert.equal(sb.cli('iterm2', 'reattach', 'guard', '--existing-tty', '/dev/not-live').status, 0);
});


test('plain shell creation and recovery execute input instead of repeating the staging process', async (t) => {
  const sb = sandbox(t);
  const cwd = sb.makeDir('interactive-shell');
  assert.equal(sb.cli('new', 'shell', '--name', 'interactive-shell', '--cwd', cwd).status, 0);
  for (const phase of ['created', 'restored']) {
    if (phase === 'restored') {
      assert.equal(sb.cli('snapshot').status, 0);
      killServer(sb);
      const restored = sb.cli('ensure', 'interactive-shell');
      assert.equal(restored.status, 0, restored.stderr);
    }
    const result = join(cwd, phase);
    sb.tmux('send-keys', '-t', '=interactive-shell:', '-l', `printf shell-ready > ${shellQuote(result)}`);
    sb.tmux('send-keys', '-t', '=interactive-shell:', 'Enter');
    await waitFor(() => existsSync(result) && readFileSync(result, 'utf8') === 'shell-ready', `${phase} shell executes input`);
    assert.equal(realpathSync(sb.tmux('display-message', '-p', '-t', '=interactive-shell:', '#{pane_current_path}').trim()), realpathSync(cwd));
  }
});


test('new shell and exit remain responsive with stale tickets and snapshot hooks', async t => {
  const sb = sandbox(t), ctx = sb.ctx();
  sb.tmux('new-session', '-d', '-s', 'keep-server', 'sleep 3600');
  assert.equal(sb.cli('tmux', 'install').status, 0);
  const tickets = join(ctx.config.stateDir, 'ensure-tickets');
  mkdirSync(tickets, { recursive: true });
  const exited = spawnSync(process.execPath, ['-e', 'process.exit(0)']);
  for (let i = 0; i < 500; i++) writeFileSync(join(tickets, `dead-${i}.json`),
    JSON.stringify({ id: `dead-${i}`, pid: exited.pid, number: 1, createdAt: Date.now() }));
  const start = performance.now();
  assert.equal(sb.cli('new', 'shell', '--cwd', sb.root, '--name', 'responsive').status, 0);
  const createdMs = Math.round(performance.now() - start);
  const marker = join(sb.root, 'ready');
  sb.tmux('send-keys', '-t', '=responsive:', `printf ready > ${shellQuote(marker)}`, 'Enter');
  await waitFor(() => existsSync(marker), 'usable shell');
  const exitStart = performance.now();
  sb.tmux('send-keys', '-t', '=responsive:', 'exit', 'Enter');
  await waitFor(() => !ctx.tmux.hasSession('responsive'), 'shell exits with hooks installed');
  const exitedMs = Math.round(performance.now() - exitStart);
  await waitFor(() => !ctx.store.newest()?.sessions.some(row => row.name === 'responsive'), 'closure persisted');
  assert.ok(ctx.tmux.hasSession('keep-server'), 'unrelated session survives');
  t.diagnostic(JSON.stringify({ createdMs, exitedMs }));
});

test('reattaching a managed session skips discovery; attaching an unmanaged one still adopts', async (t) => {
  const sb = sandbox(t), ctx = sb.ctx(), script = join(sb.root, 'claude');
  writeFileSync(script, 'setInterval(() => {}, 10000)');
  sb.cli('new', 'shell', '--name', 'managed', '--cwd', sb.root);
  ctx.tmux.newSession('loose', sb.root, `${shellQuote(process.execPath)} ${shellQuote(script)}`);
  const attach = async (session: string) => {
    const client = spawn('tmux', ['-L', sb.socket, '-C', 'attach-session', '-t', `=${session}`], { env: sb.env, stdio: ['pipe', 'ignore', 'ignore'] });
    t.after(() => client.kill());
    await waitFor(() => sb.tmux('list-clients', '-t', `=${session}`, '-F', '#{client_name}').trim(), `${session} client`);
    return sb.tmux('list-clients', '-t', `=${session}`, '-F', '#{client_tty}').trim();
  };
  const agentOf = (session: string) => sb.tmux('display-message', '-p', '-t', `=${session}:`, '#{@berth_agent}').trim();
  clientAttached(ctx, { session: 'managed', tty: await attach('managed'), termtype: '' });
  assert.equal(agentOf('loose'), '', 'a managed reattach does not scan other sessions');
  clientAttached(ctx, { session: 'loose', tty: await attach('loose'), termtype: '' });
  assert.equal(agentOf('loose'), 'claude');
});

test('a terminal nobody reads never holds up a state write (spec §4.2.2)', (t) => {
  const sb = sandbox(t), ctx = sb.ctx();
  const unread = join(sb.root, 'unread-tty');
  assert.equal(spawnSync('mkfifo', [unread]).status, 0);
  const reader = openSync(unread, constants.O_RDONLY | constants.O_NONBLOCK); // attached, and never read
  t.after(() => closeSync(reader));
  const started = Date.now();
  // Far more than a pipe holds: a waiting write would stop here for good.
  for (let i = 0; i < 4000; i++) presentState(ctx.tmux, 'web', 'working', { clients: [{ tty: unread, termtype: 'xterm.js' }] });
  assert.ok(Date.now() - started < 10_000);
});

test('doctor reports tmux hooks that run an earlier Berth, which an editor replaces only on reload', (t) => {
  const sb = sandbox(t);
  sb.tmux('new-session', '-d', '-s', 'boot', 'sleep 3600');
  const version = sb.cli('version').stdout.trim();
  for (const manifest of ['../../package.json', '../../../vscode/package.json']) {
    assert.equal(JSON.parse(readFileSync(new URL(manifest, import.meta.url), 'utf8')).version, version, manifest);
  }
  assert.equal(sb.cli('tmux', 'install').status, 0);
  assert.doesNotMatch(sb.cli('doctor').stdout, /tmux hooks:/, 'its own hooks are current');
  const other = join(sb.root, 'other cli.mjs');
  for (const [body, expected] of [
    ['process.exit(2);', /tmux hooks: they run an earlier Berth \(.*other cli\.mjs\), older than this/],
    ['console.log("0.0.1");', /tmux hooks: they run Berth 0\.0\.1 /],
    [`console.log(${JSON.stringify(version)});`, undefined],
  ] as const) {
    writeFileSync(other, `${body}\n`);
    installTmux(sb.ctx().tmux, other, sb.env);
    const found = sb.cli('doctor').stdout;
    if (expected) assert.match(found, expected); else assert.doesNotMatch(found, /tmux hooks:/);
  }
});
