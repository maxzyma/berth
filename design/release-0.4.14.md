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

## Publication

The first run for tag `v0.4.14` published nothing: one macOS job lost its
network connection during `npm ci`, and on Linux a sandbox teardown met a close
marker written after the directory was listed. The teardown was fixed in the
tests and the tag moved to that commit. The
[release workflow](https://github.com/maxzyma/berth/actions/runs/46549717651)
then passed on its first attempt: on macOS 15 and macOS 15 Intel, 433 tests
passed, 11 opt-in tests skipped, zero failures; the Linux and Windows jobs also
passed. npm `latest`, [GitHub Releases](https://github.com/maxzyma/berth/releases/tag/v0.4.14)
and the VS Code Marketplace publish 0.4.14. `scripts/verify-release.mjs` found
the npm archive identical to the GitHub archive and to the registry's integrity,
and the Marketplace VSIX identical to the GitHub one. Private-identifier and
credential scans of the 215 published files found nothing. The official VSIX is
installed locally, with all 33 extension payload files matching the archive
(ignoring VS Code's installation metadata). See the
[publication receipt](assets/code-review/release-0.4.14.json).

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
