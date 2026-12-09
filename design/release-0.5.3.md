# Release 0.5.3

## Scope

See the [release notes](../packages/vscode/CHANGELOG.md). The first step of
spec §4.4 behind the release switch `unified_names`, off by default: the core
gives every managed session an identity and computes each row's label; the side
bar shows the label, pins are kept under the identity, and the terminal title
shows the label. The subtitle no longer takes a line of punctuation alone.

## Validation

macOS, tmux 3.6a, Claude Code 2.1.337, 2026-12-08, on private tmux sockets with
this build's hook as the only Berth hook and the switch on:

- A new session's row was labelled with its session name, then with the title
  the agent generated after its first reply, marked as generated.
- After `/rename` the row carried the new title at once; the session name and
  the terminal title followed with the next message.
- Through `/rename`, `/clear` and messages the session identity did not change.
- With no older Berth hooks loaded, the identity was in the newest snapshot and
  the session had the same identity after the tmux server was killed and the
  session restored.
- With the installed 0.5.2 tmux hooks also loaded, snapshots alternated between
  having and lacking the identity, and a restored session got a new one: a
  snapshot written by an older Berth drops the field.
- Unit tests: 458, 447 passed, 0 failed, 11 skipped. With the switch off the
  existing tests pass unchanged, except that a snapshot now holds the identity.

## Acceptance in a real window

2026-12-09, the maintainer's VS Code window with the official 0.5.3 and
`unified_names = true`, one session created through Berth for the purpose:

- After its first reply the row showed the title Claude Code generated, in
  secondary italic text.
- After `/rename` the row showed the new title; with the next message the tmux
  session name and the terminal tab followed.
- The row was pinned, then `/clear` and a second `/rename` changed its
  conversation and its session name; it stayed in Pinned under the new name.
- Sessions older builds created showed their conversation titles without any
  change to them.
- The notification still named the session by its session name while the row
  showed a generated title: the places not yet converted.
- A pin surviving the loss of the tmux server was not tried in the window; the
  identity surviving it was measured on a private socket (above).

## Not verified

- A snapshot written by an older Berth, for example an older command-line
  install beside a newer extension, loses the identity; a session restored
  from it gets a new one and its pins made with the switch on are not found.
  This must be closed before the switch is on by default.
- The cost of reading generated titles on large transcripts was not measured.
- Only Claude Code has a generated title; other agents show a set title or the
  session name.
- The VS Code integration suite was not run.

## Publication

The [release workflow](https://github.com/maxzyma/berth/actions/runs/48108360761)
for tag `v0.5.3` passed on its second attempt. On the first, the macOS 15 job
was cancelled after 15 minutes without starting: GitHub reported that no hosted
macOS arm64 runner acquired it; the other platforms passed and nothing was
published. On the second, on macOS 15 and macOS 15 Intel, 447 tests passed, 11
opt-in tests skipped, zero failures; the Linux and Windows jobs also passed.
npm `latest`, [GitHub Releases](https://github.com/maxzyma/berth/releases/tag/v0.5.3)
and the VS Code Marketplace publish 0.5.3. `scripts/verify-release.mjs` found
the npm archive identical to the GitHub archive and to the registry's integrity,
and the Marketplace VSIX identical to the GitHub one. Private-identifier and
credential scans of the 215 published files found nothing. The official VSIX is
installed locally, with all 33 extension payload files matching the archive
(ignoring VS Code's installation metadata). It was published with the items
under *Not verified* still open. See the
[publication receipt](assets/code-review/release-0.5.3.json).
