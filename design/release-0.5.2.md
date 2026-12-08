# Release 0.5.2

## Scope

See the [release notes](../packages/vscode/CHANGELOG.md). A session and its
conversation now have one name, with the conversation title a person set as the
source (spec §4.2.1). Before, Berth passed every session name to the agent at
launch and at recovery, including generated default names, and a session kept
its name when it resumed another conversation. The hook-silence warning no
longer counts prompts written before the session bound its conversation
(spec §4.2).

## Validation

macOS, tmux 3.6a, Claude Code 2.1.337, 2026-12-08, on private tmux sockets:

- Logging hooks alone: without `--name` the agent wrote a generated title to
  its transcript and reported none in its events; `/rename` fired no event and
  the next `UserPromptSubmit` carried the new title; `/clear` carried a set
  title into the new conversation; `/resume` reported the chosen conversation's
  title in its `SessionStart`.
- With this build's hook as the only Berth hook: a session created with a
  default name launched without `--name`; after `/rename` and one message the
  session had the new title as its name; after `/resume` to a conversation with
  no title it returned to the default name.
- With this build's hook beside the installed 0.5.1 hook: a rename made in
  Berth reached the agent, whose next event reported it as the title, and the
  name stayed through `/clear`. In this run the return to the default name
  after `/resume` did not happen; two Berth hooks answering one event is not a
  supported arrangement, and the single-hook run above passed.
- On the maintainer's machine a session that resumed an older conversation
  carried the hook-silence warning; the new build, reading the same sessions,
  reports none.
- Unit tests: 457, 446 passed, 0 failed, 11 skipped.

## Not verified

- The VS Code window was not observed: a pin, unread mark, reminder or open
  terminal following a session renamed by the core is covered by a unit test
  only.
- Qoder CLI was not run. It launches without `--name` for a default name and
  resumes by ID alone, as Claude Code does; its session name does not follow
  its title.
- Sessions created by an earlier build do not follow their title.
- A title set in the agent and then a rename in Berth, with no event between
  them, resolves to the agent's title although the Berth rename was later.
- The VS Code integration suite was not run.

## Publication

The [release workflow](https://github.com/maxzyma/berth/actions/runs/48075223219)
for tag `v0.5.2` passed on its first attempt: on macOS 15 and macOS 15 Intel,
446 tests passed, 11 opt-in tests skipped, zero failures; the Linux and Windows
jobs also passed. npm `latest`, [GitHub Releases](https://github.com/maxzyma/berth/releases/tag/v0.5.2)
and the VS Code Marketplace publish 0.5.2. `scripts/verify-release.mjs` found
the npm archive identical to the GitHub archive and to the registry's integrity,
and the Marketplace VSIX identical to the GitHub one. Private-identifier and
credential scans of the 215 published files found nothing. The official VSIX is
installed locally, with all 33 extension payload files matching the archive
(ignoring VS Code's installation metadata). It was published with the items
under *Not verified* still open. See the
[publication receipt](assets/code-review/release-0.5.2.json).
