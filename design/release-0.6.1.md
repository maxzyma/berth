# Release 0.6.1

## Scope

See the [release notes](../packages/vscode/CHANGELOG.md). With iTerm2 left
open, a pane whose tmux server ended under it returns to its session (spec
§7.3), and sessions of a server that ended in order can be restored at once
(spec §5.3).

## Validation

- Unit tests: 471, 460 passed, 0 failed, 11 skipped. New tests cover the pane
  recording its tmux server, the core answering only for a failed client whose
  server is gone, reattachment right after an orderly server end, and the
  generated script asking only when a pane's client ends with a reported status.
- In an isolated iTerm2 3.7.0 instance with a private tmux server and stand-in
  agents, `scripts/accept-iterm2.mjs` passed every check in two consecutive
  runs of the released code: panes marked on attach; a pane detached by hand
  left at its shell; attached panes back in their sessions about a second
  after the server ended, with the agent session resumed; a prompt with typed
  text left alone; the pane of a last session that ended on its own left at
  its shell; a restored pane back in its session after a quit during which the
  server was lost; the script ending with iTerm2 after a quit and after a kill.
- An independent review of the changes found that the pane of a last session
  that ended on its own was pulled back; the client's exit status now decides
  (spec §7.3), with the case above as its check.

## Not verified

- A real agent CLI resuming in the returned pane: the runs used stand-in
  agents. Resuming itself is unchanged.
- Launchers other than a plain `tmux attach`: whether the shell reports the
  tmux client's exit status through them.
- Layout restoration after an iTerm2 crash (manual acceptance I5, step 3): the
  isolated instance stays in the background, where iTerm2 does not save the
  state that step depends on. A reboot was not run.
- The VS Code integration suite and manual cases V8 and V9 were not run. The
  recovery change is in the core, which both frontends use.
- Known limits, not changed in this release: with many panes and slow
  recovery, a pane waiting for the state lock can time out and is not asked
  again; a pane whose watcher fails stops being watched until iTerm2 restarts;
  with several tmux sockets and equal session names, a pane can be attached to
  the session of that name on the installed socket.
