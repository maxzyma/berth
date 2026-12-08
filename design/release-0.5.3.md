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

## Not verified

- A snapshot written by an older Berth, for example an older command-line
  install beside a newer extension, loses the identity; a session restored
  from it gets a new one and its pins made with the switch on are not found.
  This must be closed before the switch is on by default.
- The cost of reading generated titles on large transcripts was not measured.
- Only Claude Code has a generated title; other agents show a set title or the
  session name.
- The VS Code integration suite was not run.
