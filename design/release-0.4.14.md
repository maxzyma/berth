# Release 0.4.14

## Scope

See the [release notes](../packages/vscode/CHANGELOG.md). A closure settles,
and so counts as ended on purpose, only when its tmux server is still running
60 seconds after the session closed; a closure that empties or precedes the end
of its server never settles, and the session waits to be restored (spec §5.2,
§5.3). Agent sessions Berth launches or recovers set `remain-on-exit failed`:
a clean exit closes the session, a failed exit or a signal keeps the pane and
the session reports a failed recovery with the exit status, retried through
Retry Recovery (spec §5.4). In iTerm2 the tab status is the one place a tab
shows state, and `berth doctor` reports a second writer (spec §7.4).

## Validation

macOS, 2026-12-01:

- Unit and controller suite: 433 passed, 11 opt-in native tests skipped, 0 failed.
  New cases cover agents closed moments before their server ends, a killed
  server closing all its sessions together, and an agent that fails keeping its
  session while a clean exit ends it.
- An isolated run with real timing, on a private tmux socket, settled a session
  that exited by itself after its server outlived it, and restored sessions
  after a simulated shutdown and after an orderly server kill. It ran before
  the kept failed pane was added; the settling logic is unchanged since.
- With tmux 3.6a, `remain-on-exit failed` closed a pane whose program exited 0
  and kept one that exited 3 and one killed by SIGKILL. Claude Code exited 0 on
  `/exit` and 143 on SIGTERM.
- On the maintainer's machine a development build installed the new
  `session-closed` hook on the running server after a window reload. Recovery
  after a real restart was not exercised.
- The webview review suite and the VS Code integration suite were not re-run
  locally; this release changes no frontend code. Manual cases V8, V9 and I5
  were not re-run; the [0.4.6 results](manual-acceptance.md#results) remain the
  latest.

## Accepted limits

Sessions already running keep the pane-exit setting they started with, and
sessions Berth discovered but did not launch are left as they are: their agents
close the session on any exit. The exit statuses of agents other than Claude
Code were not measured; an agent that exits non-zero on a normal quit leaves a
failed pane each time. The value `failed` needs tmux 3.2 or later
([tmux CHANGES](https://github.com/tmux/tmux/blob/master/CHANGES)); on an older
tmux a failed agent closes its session as before. A session ended on purpose
less than 60 seconds before a shutdown comes back after the restart.

The limits of [0.4.13](release-0.4.13.md#accepted-limits) still apply.
