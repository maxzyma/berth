#!/usr/bin/env node
/**
 * Acceptance of Berth for iTerm2 in an isolated iTerm2 instance
 * (design/manual-acceptance.md, I5): a dedicated copy of the official
 * application started with its own `-suite`, a private tmux server, a
 * temporary HOME and stand-in agents. Nothing of the daily iTerm2, tmux
 * server or Berth state is read or written.
 *
 *   npm run build
 *   node scripts/accept-iterm2.mjs --app <dedicated iTerm2 copy> --suite <suite name>
 *
 * The suite must already exist with the Python API enabled and one profile.
 * The instance is started hidden and in the background and is never activated,
 * so checks that need a foreground window (layout after a crash) are reported,
 * not judged.
 */
import { spawnSync } from 'node:child_process';
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

const LSREGISTER = '/System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister';
const DAILY_SUITE = 'com.googlecode.iterm2';
const repo = dirname(dirname(fileURLToPath(import.meta.url)));
const cli = join(repo, 'packages/core/dist/src/cli/main.js');

const { values } = parseArgs({ options: { app: { type: 'string' }, suite: { type: 'string' }, keep: { type: 'boolean' } } });
function refuse(message) { process.stderr.write(`accept-iterm2: ${message}\n`); process.exit(2); }
if (process.platform !== 'darwin') refuse('macOS only');
if (!values.app || !values.suite) refuse('usage: node scripts/accept-iterm2.mjs --app <dedicated iTerm2 copy> --suite <suite name> [--keep]');
if (!existsSync(cli)) refuse('run npm run build first');

// `open` hands its caller's environment to the application, and so does every child here.
const clean = Object.fromEntries(Object.entries(process.env).filter(([key]) =>
  !/^(BERTH_|TMUX|ITERM|XDG_)/.test(key) && !['CLAUDE_CONFIG_DIR', 'CODEX_HOME', 'QODER_CONFIG_DIR', 'COPILOT_HOME', 'KIMI_CODE_HOME'].includes(key)));
function run(command, args, options = {}) {
  return spawnSync(command, args, { encoding: 'utf8', env: clean, ...options });
}
function need(result, what) {
  if (result.status !== 0) throw new Error(`${what}: ${result.stderr || result.stdout}`);
  return result.stdout;
}

const app = realpathSync(values.app);
const suite = values.suite;
const binary = join(app, 'Contents/MacOS/iTerm2');
const support = join(homedir(), 'Library/Application Support', suite);
const autoLaunch = join(support, 'Scripts/AutoLaunch');
if (app === '/Applications/iTerm.app' || !existsSync(binary)) refuse('--app must be a dedicated copy of iTerm2, not the installed application');
if (!/^[\w.-]+$/.test(suite) || suite === DAILY_SUITE || suite === 'iTerm2') refuse('--suite must name a dedicated suite');
if (!existsSync(support)) refuse(`suite has no Application Support directory: start the copy once with -suite ${suite}`);
if (run('defaults', ['read', suite, 'EnableAPIServer']).stdout.trim() !== '1') refuse('enable the Python API in the suite first');
const instance = () => run('pgrep', ['-f', `${binary} -suite ${suite}`]).stdout.split('\n').filter(Boolean).map(Number);
// iTerm2 starts scripts through another path to the same directory, so match on the suite and the file.
const scripts = (name) => run('pgrep', ['-f', `${suite.replaceAll('.', '\\.')}.*/Scripts/AutoLaunch/${name.replaceAll('.', '\\.')}`]).stdout.split('\n').filter(Boolean);
if (instance().length) refuse('that suite is already running');

const root = realpathSync(mkdtempSync(join(tmpdir(), 'berth-accept-')));
const socket = join(root, 't.sock');
const tag = `acc${Math.random().toString(36).slice(2, 6)}`;
const names = { lost: `${tag}-lost`, kept: `${tag}-kept`, typed: `${tag}-typed` };
const realTmux = need(run('/bin/sh', ['-c', 'command -v tmux']), 'find tmux').trim();
const shim = join(root, 'tmux');
const berthEnv = { ...clean, HOME: join(root, 'home'), XDG_CONFIG_HOME: join(root, 'config'), XDG_STATE_HOME: join(root, 'state'), XDG_DATA_HOME: join(root, 'data') };
const berth = (...args) => run(process.execPath, [cli, '--socket-path', socket, ...args], { env: berthEnv });
const tmux = (...args) => run(realTmux, ['-S', socket, ...args]);
const results = [];
function check(ok, what, detail = '') {
  results.push(ok);
  process.stdout.write(`${ok ? 'ok  ' : 'FAIL'} ${what}${detail ? ` — ${detail}` : ''}\n`);
}
const note = (what) => process.stdout.write(`note ${what}\n`);
const sleep = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
function until(probe, ms) {
  for (const deadline = Date.now() + ms; Date.now() < deadline; sleep(100)) {
    const value = probe();
    if (value) return value;
  }
  return undefined;
}
const state = () => { try { return JSON.parse(readFileSync(join(root, 'state.json'), 'utf8')); } catch { return undefined; } };
const fresh = () => { const now = state(); return now && !now.error && Date.now() / 1000 - now.at < 2 ? now : undefined; };
const pane = (label) => fresh()?.panes[label];
const clients = () => tmux('list-clients', '-F', '#{client_tty} #{session_name}').stdout.split('\n').filter(Boolean);
const attached = (label) => { const now = pane(label); return Boolean(now?.tty) && clients().includes(`${now.tty} ${names[label]}`); };
const server = () => tmux('display-message', '-p', '#{start_time}-#{pid}').stdout.trim();
const resumed = (label) => { try { return readFileSync(join(root, 'argv', names[label]), 'utf8').trim().split('\n').slice(-2).join(' '); } catch { return ''; } };
function send(label, text) {
  writeFileSync(join(root, 'cmd', `${Date.now()}-${label}.json`), JSON.stringify({ pane: label, text }));
}
function command(label, body) {
  writeFileSync(join(root, 'cmd', `${Date.now()}-${label}.json`), JSON.stringify({ pane: label, ...body }));
}
function endServer() {
  const sessions = need(tmux('list-sessions', '-F', '#{session_name}'), 'list private sessions').split('\n').filter(Boolean);
  if (sessions.some((name) => !name.startsWith(`${tag}-`))) throw new Error(`refusing to end a server with other sessions: ${sessions}`);
  need(tmux('kill-server'), 'end the private server');
}
function launch() {
  need(run('open', ['-g', '-j', '-n', '-a', app, '--args', '-suite', suite]), 'start the isolated instance');
  return until(() => instance()[0], 20_000);
}
function stop(pid, signal) {
  try { process.kill(pid, signal); } catch { /* already gone */ }
  return Boolean(until(() => { try { process.kill(pid, 0); return false; } catch { return true; } }, 15_000));
}

const DRIVER = `#!/usr/bin/env python3
"""Berth acceptance driver. Installed and removed by scripts/accept-iterm2.mjs."""
import asyncio, json, os, time
import iterm2
ROOT = ${JSON.stringify(root)}
NAMES = ${JSON.stringify(names)}
ATTACH = ${JSON.stringify(Object.fromEntries(Object.entries(names).map(([label, name]) => [label, `${shim} -S ${socket} attach -t =${name}`])))}
LOOP = []

def publish(value):
    with open(ROOT + "/state.tmp", "w") as out:
        json.dump(dict(value, at=time.time()), out)
    os.replace(ROOT + "/state.tmp", ROOT + "/state.json")

async def marked(connection):
    app = await iterm2.async_get_app(connection)
    found = {}
    for window in app.terminal_windows:
        for tab in window.tabs:
            for session in tab.sessions:
                # The driver's own mark: Berth clears its marks from a pane whose session is gone for good.
                label = await session.async_get_variable("user.acceptPane")
                if label in NAMES:
                    found[label] = session
    return found

async def create(connection):
    window = await iterm2.Window.async_create(connection)
    for _ in range(40):
        await asyncio.sleep(0.5)
        app = await iterm2.async_get_app(connection)
        now = app.get_window_by_id(window.window_id)
        if now and now.tabs and now.tabs[0].sessions:
            break
    first = now.tabs[0].sessions[0]
    second = await first.async_split_pane(vertical=True)
    third = await second.async_split_pane(vertical=True)
    panes = dict(zip(NAMES, (first, second, third)))
    await asyncio.sleep(3)
    for label, session in panes.items():
        await session.async_set_variable("user.acceptPane", label)
        # More output than the scrollback keeps: line numbers must still agree once early lines are dropped.
        await session.async_send_text("seq 1 1500; " + ATTACH[label] + "\\n")
    return panes

async def drive(connection):
    try:
        if os.path.exists(ROOT + "/create"):
            os.remove(ROOT + "/create")
            await asyncio.sleep(4)
            panes = await create(connection)
        else:
            panes = {}
            for _ in range(60):
                panes = await marked(connection)
                if len(panes) == len(NAMES):
                    break
                await asyncio.sleep(0.5)
            if len(panes) != len(NAMES):
                publish({"error": "marked panes were not restored", "found": sorted(panes)})
                return
        while True:
            rows = {}
            for label, session in panes.items():
                job, tty, name, server, ident = [await session.async_get_variable(v) for v in ("jobName", "tty", "user.berthSession", "user.berthServer", "user.berthSessionId")]
                prompt = await iterm2.async_get_last_prompt(connection, session.session_id)
                screen = await session.async_get_screen_contents()
                text = "".join(screen.line(i).string for i in range(screen.number_of_lines))
                rows[label] = {"job": job, "tty": tty, "session": name, "server": server, "id": ident, "told": "Berth: this pane was not returned" in text, "released": "no longer exists and was not saved" in text,
                               "prompt": prompt and [prompt.state.name, prompt.command]}
            publish({"panes": rows})
            for name in sorted(os.listdir(ROOT + "/cmd")):
                with open(ROOT + "/cmd/" + name) as source:
                    command = json.load(source)
                os.remove(ROOT + "/cmd/" + name)
                if "set" in command:
                    await panes[command["pane"]].async_set_variable(*command["set"])
                else:
                    await panes[command["pane"]].async_send_text(command["text"])
            if os.path.exists(ROOT + "/quit"):
                os.remove(ROOT + "/quit")
                await iterm2.MainMenu.async_select_menu_item(connection, "Quit iTerm2")
            await asyncio.sleep(0.1)
    except Exception as error:
        publish({"error": repr(error)})
        raise

async def main(connection):
    LOOP.append(asyncio.ensure_future(drive(connection)))

iterm2.run_forever(main)
`;

const backup = join(root, 'suite-berth.py');
const preferences = join(root, 'preferences.plist');
let pid;
try {
  for (const directory of ['home', 'config/berth', 'state', 'argv', 'cmd', 'work/lost', 'work/kept', 'work/typed']) mkdirSync(join(root, directory), { recursive: true });
  // Each token in `slow` delays one tmux call, so text can reach a prompt while the core is still answering.
  writeFileSync(shim, `#!/bin/sh\nfor token in ${JSON.stringify(join(root, 'slow'))}/*; do\n  if rm "$token" 2>/dev/null; then sleep 2; break; fi\ndone\nexec ${JSON.stringify(realTmux)} "$@"\n`);
  writeFileSync(join(root, 'standin.sh'), '#!/bin/sh\nout="$1"; shift\nprintf \'%s\\n\' "$@" > "$out"\nexec sleep 3600\n');
  for (const file of [shim, join(root, 'standin.sh')]) chmodSync(file, 0o755);
  const standin = `${join(root, 'standin.sh')} ${join(root, 'argv')}/{name} claude`;
  writeFileSync(join(root, 'config/berth/config.toml'),
    `[tmux]\nbinary = ${JSON.stringify(shim)}\n\n[agents.claude]\nlaunch = ${JSON.stringify(`${standin} launch {args}`)}\nresume = ${JSON.stringify(`${standin} resume {agent_session_id} {args}`)}\n`);
  writeFileSync(join(root, 'bashrc'), `export PATH=${dirname(realTmux)}:/usr/bin:/bin:/usr/sbin:/sbin\nunset TMUX TMUX_PANE\nPS1='accept\\$ '\n`
    // One-shot tokens, as for the shim: a shell that takes one starts slowly, or without shell integration
    // under restored contents that still carry the prompt marks of the shell before it.
    + `for token in ${JSON.stringify(join(root, 'slow-shell'))}/*; do rm "$token" 2>/dev/null && { sleep 3; break; }; done\n`
    + `for token in ${JSON.stringify(join(root, 'plain-shell'))}/*; do rm "$token" 2>/dev/null && { return; }; done\n`
    + `source ${JSON.stringify(join(app, 'Contents/Resources/iterm2_shell_integration.bash'))}\n`);

  for (const [label, name] of Object.entries(names)) {
    need(berth('new', 'claude', '--name', name, '--cwd', join(root, 'work', label), '--origin', 'iterm2'), `create ${name}`);
    need(berth('stamp', '--session', name, `agentSessionId=${label}-1`), `bind ${name}`);
  }
  need(berth('snapshot'), 'snapshot');
  need(berth('tmux', 'install'), 'tmux install');
  need(berth('iterm2', 'install'), 'iterm2 install');
  if (!existsSync(join(root, 'state/berth'))) throw new Error('Berth state did not land in the temporary state directory');

  mkdirSync(autoLaunch, { recursive: true });
  if (existsSync(join(autoLaunch, 'berth.py'))) copyFileSync(join(autoLaunch, 'berth.py'), backup);
  copyFileSync(join(root, 'home/Library/Application Support/iTerm2/Scripts/AutoLaunch/berth.py'), join(autoLaunch, 'berth.py'));
  writeFileSync(join(autoLaunch, 'berth_accept_driver.py'), DRIVER, { mode: 0o755 });
  rmSync(join(support, 'SavedState'), { recursive: true, force: true }); // earlier runs' windows point at deleted directories
  need(run('defaults', ['export', suite, preferences]), 'export suite preferences');
  const edited = join(root, 'preferences-run.plist');
  copyFileSync(preferences, edited);
  for (const [key, value] of [['Command', `/bin/bash --noprofile --rcfile ${join(root, 'bashrc')}`], ['Custom Command', 'Yes'], ['Working Directory', join(root, 'work')], ['Custom Directory', 'Yes']]) {
    need(run('plutil', ['-replace', `New Bookmarks.0.${key}`, '-string', value, edited]), `set profile ${key}`);
  }
  need(run('defaults', ['import', suite, edited]), 'import suite preferences');

  // 1. Attach: each pane records its session and its tmux server.
  writeFileSync(join(root, 'create'), '');
  pid = launch();
  if (!pid) throw new Error('the isolated instance did not start');
  const leaked = run('ps', ['eww', '-p', String(pid)]).stdout.split(' ').filter((word) => /^(BERTH_|TMUX)/.test(word));
  check(leaked.length === 0, 'the instance starts without Berth or tmux variables', leaked.join(' '));
  const first = server();
  check(Boolean(until(() => Object.keys(names).every(attached), 60_000)), 'three panes attach to their sessions');
  check(Boolean(until(() => Object.keys(names).every((label) => pane(label)?.session === names[label] && pane(label)?.server === first && pane(label)?.id), 15_000)),
    'each pane is marked with its session and server', first);

  // 2. A pane detached by hand stays at its shell.
  need(tmux('detach-client', '-t', pane('kept').tty), 'detach kept');
  sleep(6000);
  check(!attached('kept') && pane('kept')?.job !== 'tmux', 'a pane detached by hand stays at its shell');

  // 3. Server loss with iTerm2 open: attached panes return, a prompt with text is left alone.
  mkdirSync(join(root, 'slow'));
  for (const token of ['1', '2', '3', '4']) writeFileSync(join(root, 'slow', token), '');
  endServer();
  check(Boolean(until(() => pane('typed') && pane('typed').job !== 'tmux', 10_000)), 'the tmux clients end with their server');
  send('typed', 'echo typed');
  const back = until(() => attached('lost'), 60_000);
  rmSync(join(root, 'slow'), { recursive: true, force: true });
  const core = back ? undefined : berth('iterm2', 'reattach', names.lost, '--after-server', first);
  check(Boolean(back), 'after the server ends, the attached pane returns to its session', core ? `asked now, the core answers ${core.status}: ${(core.stderr || core.stdout).trim()}` : '');
  check(server() !== first && resumed('lost') === 'resume lost-1', 'its agent session is resumed on a new server', `${resumed('lost')} on ${server()}`);
  sleep(4000);
  check(!attached('typed') && pane('typed')?.prompt?.[1] === 'echo typed', 'a prompt with typed text is left alone', JSON.stringify(pane('typed')?.prompt));
  check(!attached('kept'), 'the pane detached by hand is still at its shell');
  send('typed', '\u0015');

  // 3b. The last session ends on its own and takes its server with it: its pane stays at its shell.
  for (const name of need(tmux('list-sessions', '-F', '#{session_name}'), 'list sessions').split('\n').filter(Boolean)) {
    if (name !== names.lost) need(tmux('kill-session', '-t', `=${name}`), `end ${name}`);
  }
  need(tmux('kill-session', '-t', `=${names.lost}`), 'end the last session');
  sleep(6000);
  check(tmux('list-sessions').status !== 0 && pane('lost')?.job !== 'tmux', 'a pane whose last session ended stays at its shell');
  send('lost', `${need(berth('iterm2', 'reattach', names.lost), 'rebuild for the next step').trim()}\n`);
  check(Boolean(until(() => attached('lost'), 30_000)), 'attached again by hand for the next step');

  // 4. Quit, lose the server while iTerm2 is closed, start again.
  // One pane is marked with a Berth session ID that no session and no snapshot has.
  command('typed', { set: ['user.berthSessionId', 'gone-for-good'] });
  sleep(2000);
  writeFileSync(join(root, 'quit'), '');
  check(stop(pid, 0), 'iTerm2 quits from its menu');
  check(Boolean(until(() => scripts('berth.py').length === 0, 8000)), 'the Berth script ends with iTerm2');
  endServer();
  mkdirSync(join(root, 'slow-shell'));
  for (const token of ['1', '2', '3']) writeFileSync(join(root, 'slow-shell', token), ''); // each restored shell takes three seconds to reach its prompt
  pid = launch();
  const restored = until(() => attached('lost'), 90_000);
  check(Boolean(restored), 'after a quit and a lost server, the restored pane is back in its session though its shell starts slowly', state()?.error ?? '');
  check(resumed('lost') === 'resume lost-1', 'its agent session is resumed again');
  const released = until(() => pane('typed')?.released && !pane('typed')?.session && !pane('typed')?.id, 30_000);
  check(Boolean(released), 'a pane whose session is gone for good says so once and is no longer marked', JSON.stringify(state()?.panes?.typed ?? state()?.error));
  check(!attached('typed'), 'and nothing is typed into it');

  // 4b. Shells without shell integration: nothing is typed, and each pane says why.
  writeFileSync(join(root, 'quit'), '');
  check(stop(pid, 0), 'iTerm2 quits again');
  mkdirSync(join(root, 'plain-shell'));
  for (const token of ['1', '2', '3']) writeFileSync(join(root, 'plain-shell', token), '');
  pid = launch();
  // The pane released in step 4 is no longer Berth's. A restored prompt mark that the new shell's own prompt lands on
  // is not told either; that layout is not produced here.
  const told = until(() => ['lost', 'kept'].every((label) => pane(label)?.told), 60_000);
  check(Boolean(told), 'restored panes whose shells report no prompt say so, though their contents carry earlier prompt marks', JSON.stringify(state()?.panes ?? state()?.error));
  check(!Object.keys(names).some(attached), 'and nothing is typed into them');
  rmSync(join(root, 'plain-shell'), { recursive: true, force: true });

  // 5. Crash. Layout after a crash depends on native state saved while iTerm2 was frontmost, which this run never is.
  if (pid && stop(pid, 'SIGKILL')) {
    check(Boolean(until(() => scripts('berth.py').length === 0, 8000)), 'the Berth script ends when iTerm2 is killed');
    pid = launch();
    const afterCrash = until(() => attached('lost'), 45_000);
    note(`after a crash the marked pane ${afterCrash ? 'returned to its session' : `did not return (${state()?.error ?? 'not attached'})`}; not judged, see I5 step 3`);
  }
} catch (error) {
  check(false, 'the run completed', error.message);
} finally {
  if (pid) stop(pid, 'SIGTERM');
  for (const leftover of [...scripts('berth.py'), ...scripts('berth_accept_driver.py')]) { try { process.kill(Number(leftover), 'SIGTERM'); } catch { /* gone */ } }
  // A killed iTerm2 leaves its session server and the shells under it running.
  const servers = () => run('pgrep', ['-f', join(support, 'iTermServer-')]).stdout.split('\n').filter(Boolean);
  for (const orphan of servers()) {
    run('pkill', ['-HUP', '-P', orphan]);
    try { process.kill(Number(orphan), 'SIGTERM'); } catch { /* gone */ }
  }
  check(!until(() => servers().length > 0, 2000), 'no session server of the instance is left running');
  rmSync(join(autoLaunch, 'berth_accept_driver.py'), { force: true });
  if (existsSync(backup)) copyFileSync(backup, join(autoLaunch, 'berth.py'));
  else rmSync(join(autoLaunch, 'berth.py'), { force: true });
  if (existsSync(preferences)) run('defaults', ['import', suite, preferences]);
  const remaining = tmux('list-sessions', '-F', '#{session_name}').stdout.split('\n').filter(Boolean);
  if (remaining.length && remaining.every((name) => name.startsWith(`${tag}-`))) tmux('kill-server');
  // The copy shares the installed application's bundle identifier; a just-ended instance can register it again.
  const registered = () => run(LSREGISTER, ['-dump'], { maxBuffer: 1 << 28 }).stdout.split('\n').some((line) => line.startsWith('path:') && line.includes(`${app} (`));
  // This holds only for the moment: a copy kept in a directory macOS scans for applications was registered again
  // within minutes with nothing running. Keeping it unregistered needs a location that is not scanned.
  run(LSREGISTER, ['-u', app]);
  let quiet = 0;
  for (let waited = 0; waited < 60 && quiet < 10; waited += 2) {
    sleep(2000);
    if (registered()) { run(LSREGISTER, ['-u', app]); quiet = 0; } else quiet += 2;
  }
  check(quiet >= 10 && !registered(), 'the dedicated copy is not registered with LaunchServices when the run ends');
  if (values.keep) process.stdout.write(`kept ${root}\n`);
  else rmSync(root, { recursive: true, force: true });
}
const failed = results.filter((ok) => !ok).length;
process.stdout.write(`${results.length - failed} passed, ${failed} failed\n`);
process.exitCode = failed ? 1 : 0;
