# Release 0.5.1

## Scope

See the [release notes](../packages/vscode/CHANGELOG.md). A restored agent
session kept its pane on any exit until a start hook confirmed the recovery, and
nothing else ended that state: when the start hook did not arrive, a clean exit
days later left "Pane is dead" (spec §5.4). The pane is now kept on any exit for
60 seconds after the resume command, applied by tmux itself, and any event
carrying the expected conversation ID confirms a recovery.

## Validation

macOS, tmux 3.6a, 2026-12-07:

- On the maintainer's machine six sessions restored in the same second two days
  earlier still had `remain-on-exit on` and recovery `requested`; one of them
  showed "Pane is dead (status 0)" after `/exit`. Other restored sessions on the
  same server were confirmed and closed normally. Why those six start hooks did
  not confirm was not established.
- Claude Code asked to resume a conversation that does not exist left within
  two seconds with status 1, so a failed exit alone already keeps that pane.
- On a private tmux socket, with the delayed narrowing set to one second: a
  pane whose command exited 0 at once stayed, with its status readable, after
  the option became `failed`; a session whose command exited 0 after the
  narrowing closed.
- Unit tests cover a later event confirming a recovery whose start hook never
  arrived, an event for another conversation confirming nothing, and tmux
  narrowing the option with no hook arriving.

## Not verified

A restore after a real restart was not exercised with this build. Sessions
restored by an earlier build keep `remain-on-exit on` until an event confirms
them or the user changes the option.

## Publication

The [release workflow](https://github.com/maxzyma/berth/actions/runs/47834474459)
for tag `v0.5.1` passed on its first attempt: on macOS 15 and macOS 15 Intel,
445 tests passed, 11 opt-in tests skipped, zero failures; the Linux and Windows
jobs also passed. npm `latest`, [GitHub Releases](https://github.com/maxzyma/berth/releases/tag/v0.5.1)
and the VS Code Marketplace publish 0.5.1. `scripts/verify-release.mjs` found
the npm archive identical to the GitHub archive and to the registry's integrity,
and the Marketplace VSIX identical to the GitHub one. Private-identifier and
credential scans of the 215 published files found nothing. The official VSIX is
installed locally, with all 33 extension payload files matching the archive
(ignoring VS Code's installation metadata). See the
[publication receipt](assets/code-review/release-0.5.1.json).
