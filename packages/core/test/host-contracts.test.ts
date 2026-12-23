import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { autoLaunchScript, attachCommand, inspectIterm2, installIterm2, iterm2Paths, SCRIPT_REVISION } from '../src/iterm2/install.js';
import { createHash } from 'node:crypto';
import { toolsFor } from '../src/tools.js';
import { createContext } from '../src/context.js';
import { shellSplit } from '../src/shell.js';
import { sandbox } from './helpers.js';

test('CR19 the generated host commands preserve custom endpoint and state configuration', (t) => {
  const sb = sandbox(t), socketPath = join(sb.root, 'berth-test-endpoint.sock');
  const ctx = createContext({ ...sb.env, BERTH_TMUX_SOCKET_PATH: socketPath });
  ctx.tmux.newSession('target', sb.root, 'sleep 3600');
  t.after(() => ctx.tmux.run(['kill-server'], true));
  const tools = toolsFor(ctx, '/fixture/cli.mjs');
  const [bin, selector, endpoint] = shellSplit(attachCommand(ctx, tools, 'target'));
  assert.equal(selector, '-S');
  assert.equal(endpoint, realpathSync(socketPath));
  const result = spawnSync(bin, [selector, endpoint, 'display-message', '-p', '-t', '=target:', '#{session_name}'], { encoding: 'utf8' });
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stdout.trim(), 'target');
  const script = autoLaunchScript(tools);
  assert.ok(script.includes('"--socket-path"'));
  assert.ok(script.includes(realpathSync(socketPath)));
  assert.ok(script.includes(sb.env.XDG_STATE_HOME));
});

test('CR20 generated iTerm adapter requires an unchanged empty prompt inside a transaction', (t) => {
  const sb = sandbox(t), script = join(sb.root, 'generated.py');
  writeFileSync(script, autoLaunchScript({ node: '/node', cli: '/cli', tmux: '/tmux' }));
  const fixture = `
import asyncio, sys, types, json
active = False
class Transaction:
    def __init__(self, connection): pass
    async def __aenter__(self):
        global active
        assert not active
        active = True
    async def __aexit__(self, *args):
        global active
        active = False
class Pane:
    session_id = 'pane'
    def __init__(self, job='zsh', state='editing', command='', unique_id='prompt', line=7):
        self.job, self.state, self.command, self.unique_id, self.line = job, state, command, unique_id, line
        self.name, self.sent = 'saved', []
    async def async_get_screen_contents(self):
        assert active
        return types.SimpleNamespace(cursor_coord=types.SimpleNamespace(y=7))
    async def async_get_variable(self, key):
        assert active
        return self.name if key.startswith('user.') else self.job
    async def async_send_text(self, text):
        assert active
        self.sent.append(text)
async def prompt(connection, session_id):
    assert active
    return types.SimpleNamespace(state=pane.state, command=pane.command, unique_id=pane.unique_id,
        command_range=types.SimpleNamespace(start=types.SimpleNamespace(y=pane.line)), prompt_range=types.SimpleNamespace(end=types.SimpleNamespace(y=pane.line)))
sys.modules['iterm2'] = types.SimpleNamespace(Transaction=Transaction, PromptState=types.SimpleNamespace(EDITING='editing'), async_get_last_prompt=prompt, RPCException=RuntimeError, run_forever=lambda main: None)
scope = {}
exec(compile(open(sys.argv[1]).read(), 'generated', 'exec'), scope)
results = {}
for name, options, change in [
    ('ready', {}, None), ('editor', {'job':'vim'}, None),
    ('busy', {'state':'running'}, None), ('typed', {'command':'echo user'}, None),
    ('unknown', {'state':'unknown'}, None), ('no_prompt_id', {'unique_id':None}, None),
    ('restored_mark', {'line':3}, None),
    ('changed_job', {}, 'job'), ('changed_prompt', {}, 'prompt'), ('changed_owner', {}, 'owner')]:
    pane = Pane(**options)
    calls = []
    def attach(name, existing_ttys=(), after_server=None, client_status=None, ident=None):
        assert not active
        calls.append(name)
        if change == 'job': pane.job = 'vim'
        if change == 'prompt': pane.unique_id = 'different'
        if change == 'owner': pane.name = 'other'
        return 'tmux attach-session -t =saved'
    scope['attach_command'] = attach
    asyncio.run(scope['restore_pane'](None, pane, 'saved'))
    assert len(pane.sent) == (1 if name == 'ready' else 0), name
    if name in ['editor','busy','typed','unknown','no_prompt_id']: assert not calls, name
    results[name] = len(pane.sent)
print(json.dumps(results))
`;
  const result = spawnSync('python3', ['-c', fixture, script], { encoding: 'utf8' });
  assert.equal(result.status, 0, result.stderr);
  const cases = JSON.parse(result.stdout.trim().split('\n').at(-1)!);
  assert.equal(Object.keys(cases).length, 10);
  assert.equal(cases.ready, 1);
});

test('I6 generated iTerm adapter offers a pane back only when its tmux client ends', (t) => {
  const sb = sandbox(t), script = join(sb.root, 'generated.py');
  writeFileSync(script, autoLaunchScript({ node: '/node', cli: '/cli', tmux: '/tmux' }));
  const fixture = `
import asyncio, sys, types, json
class Stop(Exception): pass
class Transaction:
    def __init__(self, connection): pass
    async def __aenter__(self): pass
    async def __aexit__(self, *args): pass
class Pane:
    session_id = 'pane'
    def __init__(self, variables, prompts):
        self.variables, self.prompts, self.sent, self.asked, self.injected = variables, prompts, [], 0, []
    async def async_inject(self, data):
        self.injected.append(data.decode())
    async def async_get_screen_contents(self):
        return types.SimpleNamespace(cursor_coord=types.SimpleNamespace(y=7))
    async def async_set_variable(self, key, value):
        self.variables[key] = value
    async def async_get_variable(self, key):
        return self.variables.get(key)
    async def async_send_text(self, text):
        self.sent.append(text)
class Monitor:
    def __init__(self, connection, scope, name, identifier):
        assert (scope, name, identifier) == ('session-scope', 'jobName', 'pane')
    async def __aenter__(self): return self
    async def __aexit__(self, *args): pass
    async def async_get(self):
        if not jobs: raise Stop()
        left = pane.variables['jobName'] == 'tmux' and jobs[0] != 'tmux'
        pane.variables['jobName'] = jobs.pop(0)
        # The shell reports the ended client's status before iTerm2 notices the job change.
        if left and status is not None: scope['ENDED']['pane'] = status
        return pane.variables['jobName']
async def prompt(connection, session_id):
    pane.asked += 1
    state = pane.prompts.pop(0) if pane.prompts else 'editing'
    stale = state == 'restored'
    return state and types.SimpleNamespace(state='editing' if stale else state, command='', unique_id='prompt',
        command_range=types.SimpleNamespace(start=types.SimpleNamespace(y=-1)), prompt_range=types.SimpleNamespace(end=types.SimpleNamespace(y=3 if stale else 7)))
async def no_sleep(seconds): pass
sys.modules['iterm2'] = types.SimpleNamespace(Transaction=Transaction, VariableMonitor=Monitor,
    VariableScopes=types.SimpleNamespace(SESSION='session-scope'), PromptState=types.SimpleNamespace(EDITING='editing'),
    async_get_last_prompt=prompt, RPCException=RuntimeError, run_forever=lambda main: None,
    async_get_app=lambda connection: app_of(), EachSessionOnceMonitor=types.SimpleNamespace(async_foreach_session_create_task=lambda app, watch: no_sleep(0)))
async def app_of():
    return types.SimpleNamespace(terminal_windows=[types.SimpleNamespace(tabs=[types.SimpleNamespace(sessions=[pane])])])
scope = {}
exec(compile(open(sys.argv[1]).read(), 'generated', 'exec'), scope)
scope['asyncio'].sleep = no_sleep
results = {}
both = {'user.berthSession': 'saved', 'user.berthServer': '100-7'}
for name, variables, first, sequence, prompts, status in [
    ('server_lost', both, 'tmux', ['zsh'], ['running', 'running'], 1),
    ('declined', both, 'tmux', ['zsh'], [], 1),
    ('left_in_order', both, 'tmux', ['zsh'], [], 0),
    ('status_unknown', both, 'tmux', ['zsh'], [], None),
    ('never_in_tmux', both, 'zsh', ['vim', 'zsh'], [], 1),
    ('no_server_mark', {'user.berthSession': 'saved'}, 'tmux', ['zsh'], [], 1),
    ('unmarked', {}, 'tmux', ['zsh'], [], 1),
    ('again', both, 'zsh', ['tmux', 'zsh', 'tmux', 'zsh'], [], 1),
    ('no_integration_detached', both, 'tmux', ['zsh'], [None] * 40, None),
    ('prompt_never_ready', both, 'tmux', ['zsh'], ['running'] * 40, 1)]:
    pane = Pane(dict(variables, jobName=first), list(prompts))
    jobs, calls = list(sequence), []
    scope['ENDED'].clear()
    def attach(session_name, existing_ttys=(), after_server=None, client_status=None, ident=None):
        calls.append([session_name, list(existing_ttys), after_server, client_status])
        return '' if name == 'declined' or client_status == 0 else 'tmux attach-session -t =saved'
    scope['attach_command'] = attach
    app = types.SimpleNamespace(get_session_by_id=lambda session_id: pane)
    try:
        asyncio.run(scope['watch_pane'](None, app, 'pane'))
    except Stop:
        pass
    results[name] = {'calls': calls, 'sent': pane.sent, 'asked': pane.asked}
    assert pane.injected == [], name
# The startup pass: a shell that is still starting, and one that never reports a prompt.
for name, prompts in [('startup_slow_shell', [None, 'running']), ('startup_no_prompt_reports', [None] * 60), ('startup_restored_marks', ['restored'] * 60), ('startup_restored_command', ['finished'] * 60), ('startup_session_gone', []), ('startup_session_ended', [])]:
    pane = Pane({'user.berthSession': 'saved', 'jobName': 'zsh'}, list(prompts))
    scope['attach_command'] = lambda *args: {'startup_session_gone': None, 'startup_session_ended': False}.get(name, 'tmux attach-session -t =saved')
    asyncio.run(scope['start'](None))
    results[name] = {'sent': pane.sent, 'injected': pane.injected, 'mark': pane.variables.get('user.berthSession')}
print(json.dumps(results))
`;
  const result = spawnSync('python3', ['-c', fixture, script], { encoding: 'utf8' });
  assert.equal(result.status, 0, result.stderr);
  const cases = JSON.parse(result.stdout.trim().split('\n').at(-1)!);
  const asked = [['saved', [], '100-7', 1]];
  assert.deepEqual(cases.server_lost.calls, asked);
  assert.deepEqual(cases.server_lost.sent, ['tmux attach-session -t =saved\n'], 'waits for the prompt, then sends');
  assert.deepEqual(cases.declined, { calls: asked, sent: [], asked: 1 }, 'the core declined: that server still runs');
  assert.deepEqual(cases.left_in_order, { calls: [['saved', [], '100-7', 0]], sent: [], asked: 1 }, 'detached or ended: the core is told and declines');
  assert.deepEqual(cases.status_unknown, { calls: [], sent: [], asked: 1 }, 'no status from the shell: the core is not asked');
  for (const untouched of ['never_in_tmux', 'no_server_mark', 'unmarked']) {
    assert.deepEqual(cases[untouched], { calls: [], sent: [], asked: 0 }, untouched);
  }
  assert.equal(cases.again.calls.length, 2, 'every later loss is offered again');
  assert.deepEqual(cases.prompt_never_ready.calls, [], 'no ready prompt: the core is not asked and nothing is typed');
  assert.deepEqual(cases.prompt_never_ready.sent, []);
  assert.equal(cases.prompt_never_ready.asked, 20, 'the wait is bounded: twenty tries, and no look to explain after a client ended');
  assert.deepEqual(cases.startup_slow_shell, { sent: ['tmux attach-session -t =saved\n'], injected: [], mark: 'saved' }, 'the startup pass waits for a starting shell');
  assert.deepEqual(cases.startup_no_prompt_reports.sent, []);
  assert.equal(cases.startup_no_prompt_reports.injected.length, 1, 'a shell that reports no prompt is told in its pane');
  assert.match(cases.startup_no_prompt_reports.injected[0], /shell integration/);
  assert.deepEqual([cases.startup_restored_marks.sent, cases.startup_restored_marks.injected.length], [[], 1], 'prompt marks restored with the contents are not the new shell\'s');
  assert.deepEqual([cases.startup_restored_command.sent, cases.startup_restored_command.injected.length], [[], 1], 'nor is a restored command that had finished');
  assert.deepEqual(cases.startup_session_gone.sent, []);
  assert.match(cases.startup_session_gone.injected.join(), /saved could not be restored/, 'a failure is shown, never run');
  assert.equal(cases.startup_session_gone.mark, 'saved', 'and keeps the pane marked');
  assert.deepEqual([cases.startup_session_ended.sent, cases.startup_session_ended.mark], [[], ''], 'spec §7.3 step 4: a session gone for good is said once and the pane released');
  assert.match(cases.startup_session_ended.injected.join(), /saved no longer exists/);
});

test('the iTerm2 script reports which Berth it runs: current, another, removed or none', (t) => {
  const sb = sandbox(t);
  const env = { HOME: sb.env.HOME };
  const cli = join(sb.root, 'berth cli.mjs');
  writeFileSync(cli, '// synthetic CLI\n');
  assert.equal(inspectIterm2(cli, env).state, 'missing');
  installIterm2({ node: process.execPath, cli, tmux: '/usr/bin/true' }, env);
  assert.equal(inspectIterm2(cli, env).state, 'current');
  assert.deepEqual(inspectIterm2('/elsewhere/cli.mjs', env), { state: 'other', target: cli });
  const script = iterm2Paths(env).script, written = readFileSync(script, 'utf8');
  writeFileSync(script, written.replace(/^REVISION = .*\n/m, ''));
  assert.deepEqual(inspectIterm2(cli, env), { state: 'outdated', target: 'revision none' }, 'written by an earlier Berth');
  writeFileSync(script, written);
  // Changing the generated script means raising SCRIPT_REVISION and this digest together.
  assert.deepEqual([SCRIPT_REVISION, createHash('sha256').update(autoLaunchScript({ node: '/node', cli: '/cli', tmux: '/tmux' })).digest('hex').slice(0, 12)], [2, 'dd9ddad26e34']);
  rmSync(cli);
  assert.equal(inspectIterm2('/elsewhere/cli.mjs', env).state, 'broken');
});

test('an iTerm2 script installed under an editor runtime runs it as Node', () => {
  const ctx = createContext({ HOME: '/fixture/home' });
  assert.equal(toolsFor(ctx, '/fixture/cli.mjs', true).env?.ELECTRON_RUN_AS_NODE, '1');
  assert.equal(toolsFor(ctx, '/fixture/cli.mjs', false).env?.ELECTRON_RUN_AS_NODE, undefined);
});
