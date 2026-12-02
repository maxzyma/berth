# Release 0.4.15

## Scope

See the [release notes](../packages/vscode/CHANGELOG.md). For iTerm2 clients
Berth reports agent state as iTerm2's session status record: a status word
iTerm2 ranks panes by, with the waiting note or the failed exit as its detail.
The record follows what the pane shows: it is written on attachment, on a state
change and when the agent's pane dies, and cleared when the client detaches or
switches to a session without an agent (spec §7.4). `berth tmux install` adds
the `client-detached` and `pane-died` hooks this needs.

## Validation

macOS, 2026-12-02:

- Unit and controller suite: 433 passed, 11 opt-in native tests skipped, 0 failed.
  Extended cases cover the status words and detail, clearing only the panes
  Berth wrote to on detach and on a switch to a session without an agent, the
  error status of a kept failed pane, and the two new hooks being installed,
  reloaded and invoked.
- With tmux 3.6a and iTerm2 3.7.0, a `client-detached` hook received the
  detached client's tty in `hook_client` and empty `client_tty` and
  `client_termtype`; a `client-attached` hook also saw an empty terminal type.
- The status ranking was read from iTerm2's source
  ([`StatusPrioritySettings.swift`](https://github.com/gnachman/iTerm2/blob/master/sources/Toolbelt/StatusPrioritySettings.swift)),
  not observed in the Session Status tool or the Cockpit. That a status stays
  on a pane after its client detaches follows from iTerm2 clearing a status only
  when asked; it was not observed either.
- The webview review suite and the VS Code integration suite were not re-run
  locally; this release changes no frontend code. Manual cases V8, V9 and I5
  were not re-run; the [0.4.6 results](manual-acceptance.md#results) remain the
  latest.

## Accepted limits

A pane whose tmux server ended without detaching its client keeps its last
status until it is attached again. Terminals other than iTerm2 show a kept
failed pane with the state last reported. The detail text appears in iTerm2's
Session Status tool and Cockpit, not on the tab.

The limits of [0.4.14](release-0.4.14.md#accepted-limits) still apply.
