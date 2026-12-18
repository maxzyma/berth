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
- After publication, in a real VS Code window running the published extension,
  on one throwaway shell session: the context menu listed every item,
  **Rename…** edited the name in the row and the core and the row took the new
  name, **Copy Berth Session Name** put that name on the clipboard, a reminder
  marked the row as pending, and the agent list opened under its group with
  Antigravity CLI and without Gemini CLI.

## Not verified

- The Antigravity snapshot path has not run against a real Antigravity CLI:
  the maintainer's account could not use the CLI at release time. Installation,
  the title it prints, a cancelled turn returning to idle and an approval
  showing as waiting rest on unit tests with synthetic snapshots. This release
  was published on the maintainer's decision with that condition unmet.
- What the snapshot reports while subagents run, the order of a snapshot and
  `Stop` arriving close together in a real run, and print mode.
- In a real VS Code window: renaming by double-click, the filter reaching rows
  past **Show more**, the agent session ID line with its copy button, the
  readiness findings in details, and creating a session from the agent list
  under a group.
- The VS Code integration suite was not run.

## Publication

The [release workflow](https://github.com/maxzyma/berth/actions/runs/49360959638)
for tag `v0.6.0` passed on its fifth attempt: on macOS 15 and macOS 15 Intel,
450 tests passed, 10 opt-in tests skipped, zero failures; the Linux and Windows
jobs also passed. The first four attempts ended because GitHub assigned no
arm64 macOS runner to a job, which then ran no step. npm `latest`,
[GitHub Releases](https://github.com/maxzyma/berth/releases/tag/v0.6.0) and
the VS Code Marketplace publish 0.6.0. `scripts/verify-release.mjs` found the
npm archive identical to the GitHub archive and to the registry's integrity,
and the Marketplace VSIX identical to the GitHub one. Private-identifier and
credential scans of the 214 published files found nothing. The official VSIX is
installed locally, with all 32 extension payload files matching the archive
(ignoring VS Code's installation metadata). It was published with the items
under *Not verified* still open. See the
[publication receipt](assets/code-review/release-0.6.0.json).

The tag was first pushed on the release commit and moved, before anything was
published, to a commit that differs only in the verify workflow: Homebrew no
longer provides bottles for Intel macOS, so that job now builds tmux, libevent
and jemalloc from their release archives.
