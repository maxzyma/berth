# Release 0.5.0

## Scope

See the [release notes](../packages/vscode/CHANGELOG.md). A window is one
workbench: when the user opens or starts a session in a folder outside the
window's workspace, Berth adds that folder to the workspace so its files are in
the Explorer (spec §6, *Workspace folders*). It uses the editor's workspace API
and keeps no workspace file of its own.

The sessions view takes two things from how the Codex app's side bar reads:
pinned sessions have their own section above the folders, and a row says where
it belongs. With several workspace folders a letter tile ties each folder inside
the workspace to its workspace folder, because groups can be dragged apart
(spec §6, *Groups*).

A workspace key now follows the workspace file when there is one, so adding a
folder does not change which sessions a window restores. A window keeps the
sessions stamped with a key it had before.

## Validation

Measured on 2026-12-06 with a probe extension in an isolated VS Code 1.147.0
(separate user data and extensions directories), each window starting with one
terminal, two open files in a second editor group and one unsaved document:

| Change | Terminals | Tabs, layout, unsaved document | Extension workspace state | Extension host |
|---|---|---|---|---|
| First folder added to a single-folder window through the workspace API | kept, same process | kept | fresh | restarted |
| First and second folder added to a window with no folder | kept, same process | kept | fresh after the first, kept after the second | restarted once |
| Folder added to a multi-root workspace, including a nested one | kept | kept | kept | not restarted |
| Window reopened on a workspace file | closed | closed | fresh | reloaded |
| Quit and reopen, untitled or saved workspace | restarted | restored | kept | — |

Reopening on a workspace file was therefore not used. VS Code offers no command
that saves or enters a workspace file without a file dialog or a window reload
(read in the 1.145.2 workbench: *Save Workspace As* asks for a path).

End to end, the same isolated VS Code with a 0.5.0 build installed, a private
tmux server and `berth.workspace.addFolders` set to `always`: a single-folder
window pinned and then opened a session whose folder was outside it. The window
became an untitled workspace with both folders, the extension host restarted,
the session's terminal kept its process, the pin and the terminal owner marker
were in the new workspace's state, the session was stamped with the new
workspace key and had one attached client. That run still showed a "Canceled"
error as the extensions restarted; the build was changed not to report it, and
the change has not been observed in a window.

Later runs in that isolated environment did not reach the conversion: no
terminal there reported a process ID within five seconds, including a plain
shell with Berth not installed, so those runs say nothing about Berth.

Unit tests: 454, of which 443 passed, 11 opt-in tests skipped, none failed.
Webview tests: 144 passed at 1440×900 and 1280×800, run on Chrome for Testing
through `BERTH_TEST_BROWSER`.

## Not verified

The prompt on a single-folder window (*Add*, *Always Add*, *Not Now*) has not
been seen in a window. Remote windows, light themes for the letter tiles, and
what VS Code keeps when the user saves an untitled workspace to a file were not
tested.

## Publication

The [release workflow](https://github.com/maxzyma/berth/actions/runs/47650835266)
for tag `v0.5.0` passed on its first attempt: on macOS 15 and macOS 15 Intel,
443 tests passed, 11 opt-in tests skipped, zero failures; the Linux and Windows
jobs also passed. npm `latest`, [GitHub Releases](https://github.com/maxzyma/berth/releases/tag/v0.5.0)
and the VS Code Marketplace publish 0.5.0. `scripts/verify-release.mjs` found
the npm archive identical to the GitHub archive and to the registry's integrity,
and the Marketplace VSIX identical to the GitHub one. Private-identifier and
credential scans of the 215 published files found nothing. The official VSIX is
installed locally, with all 33 extension payload files matching the archive
(ignoring VS Code's installation metadata). See the
[publication receipt](assets/code-review/release-0.5.0.json).

The release was published with the items under *Not verified* still open.
