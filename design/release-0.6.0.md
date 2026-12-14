# Release 0.6.0

## Scope

See the [release notes](../packages/vscode/CHANGELOG.md). The agent's own
session is an agent session in every name Berth writes or outputs (spec §4),
with data from earlier releases moved on read. Antigravity CLI replaces Gemini
CLI, and its state comes from the snapshot its `title` command receives (spec
§4.3). Side bar actions happen in place.

## Validation

- Unit tests: 467, 456 passed, 0 failed, 11 skipped. New tests cover the
  Antigravity state mapping, a snapshot never changing done, installation
  writing the hooks and the `title` command together, an existing `title`
  command being left alone with nothing installed, and data under earlier
  names being read.
- Webview browser suite: 156 passed at 1440×900 and 1280×800.

## Not verified

- The Antigravity snapshot path has not run against a real Antigravity CLI:
  the maintainer's account could not use the CLI at release time. Installation,
  the title it prints, a cancelled turn returning to idle and an approval
  showing as waiting rest on unit tests with synthetic snapshots. This release
  was published on the maintainer's decision with that condition unmet.
- What the snapshot reports while subagents run, the order of a snapshot and
  `Stop` arriving close together in a real run, and print mode.
- The in-place side bar actions were not accepted in a real VS Code window.
- The VS Code integration suite was not run.
