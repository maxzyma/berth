# Release 0.4.15

## Scope

See the [release notes](../packages/vscode/CHANGELOG.md). For iTerm2 clients
Berth reports agent state as iTerm2's session status record: a status word
iTerm2 places panes by, with the waiting note or the failed exit as its detail.
A done or failed pane has the word without the dot, because iTerm2 3.7 counts
a dot with a word it does not know as working.
The record follows what the pane shows: it is written on attachment, on a state
change and when the agent's pane dies, and cleared when the client detaches or
switches to a session without an agent (spec §7.4). `berth tmux install` adds
the `client-detached` and `pane-died` hooks this needs.

The Sessions view does less work that changes nothing. A refresh reads the
known sessions; discovery and the Claude activity query run at most once in 10
seconds per tmux server (`berth ls --paced`, spec §4.3). A listing or a stamp
takes a snapshot only when it changed what a snapshot records (spec §5.3):
before, a live session whose name a stopped conversation reserved caused a full
snapshot on every refresh, and every click on a session caused one too. Clicking
a session shows its terminal before terminal ownership is checked (spec §4.2.2).

Two faults that froze the view are fixed. Berth wrote state to each attached
terminal with a write that waits for the terminal to read, under the state
lock; a terminal nobody reads held both. Present since state was first shown on
terminals, it surfaced when VS Code left terminals unread after a reload. The
write no longer waits (spec §4.2.2). And a terminal that never reports a
process ID stopped terminal identification from ever finishing; it now stops
counting after 5 seconds (spec §6).

In the view, this window's folder always leads and has its own mark, a failed
refresh is one dismissible line below the list, and a key pressed after
clicking a row no longer keeps its details open (spec §6). Clicking a stopped
session whose folder is gone says so and offers a recovery folder or forgetting
it (spec §5.4). A window with no folder open has no leading group.

## Validation

macOS, 2026-12-05:

- Unit and controller suite: 437 passed, 11 opt-in native tests skipped, 0 failed.
  Extended cases cover the status words and detail, clearing only the panes
  Berth wrote to on detach and on a switch to a session without an agent, the
  error status of a kept failed pane, and the two new hooks being installed,
  reloaded and invoked. New cases cover a listing and a re-stamp that change
  nothing writing no snapshot, a paced listing discovering once per interval,
  and a status written outside attachment being cleared on detach.
- Development builds of the extension ran against one tmux server with twelve
  agent sessions and one VS Code window, under a load average of 7 to 12.
  The discovery time recorded on the server advanced every 10 seconds. A paced
  listing took 120 to 200 ms with 10 child processes; a full one took 580 to
  840 ms with 63 to 71. A click on a session kept the extension busy for 210
  to 380 ms and wrote no snapshot; before, 500 to 900 ms and one full
  snapshot per click. The terminal was asked to show 5 to 9 ms after the
  click. Several windows on one server were not measured.
- With tmux 3.6a and iTerm2 3.7.0, a `client-detached` hook received the
  detached client's tty in `hook_client` and empty `client_tty` and
  `client_termtype`; a `client-attached` hook also saw an empty terminal type.
- Observed in iTerm2 3.7.0 on a separate tmux 3.6a server with Berth's hooks
  and two sessions in two tabs: the tab showed `working`, `waiting`, `done`
  and, after a pane exited with status 3 and was kept, `error`; detaching a
  client removed its status and attaching again brought it back; titles
  carried the session name alone. The Cockpit listed the waiting pane first
  with its note, and the done and failed panes under Idle. With a dot they
  had been listed under Working, which is why they have none. The Session
  Status tool and status notifications were not looked at.
- The freeze was observed on that machine after a VS Code reload: a hook
  process sat in a write to a terminal device no client used any more for over
  four minutes, clicks failed after 5.7 seconds naming it as the lock holder,
  and the window had 12 terminals of which 6 reported a process ID. A script
  that attaches a client through a terminal nobody reads and then stamps a
  state reproduced it on 0.4.9, 0.4.10, 0.4.13, 0.4.14 and both 0.4.15 commits:
  the stamp did not return and a listing started meanwhile was still waiting
  after 12 seconds. With the fix the stamp returns and the listing takes about
  220 ms. The fix was not yet observed through another VS Code reload that
  leaves terminals unread.
- Webview review suite: 142 passed. The VS Code integration suite was not
  re-run locally. Manual cases V8, V9 and I5
  were not re-run; the [0.4.6 results](manual-acceptance.md#results) remain the
  latest.

## Publication

A first run for tag `v0.4.15` was cancelled before anything was published, and
the tag moved to the commit that carries the changes above. The
[release workflow](https://github.com/maxzyma/berth/actions/runs/47607532114)
then passed on its first attempt: on macOS 15 and macOS 15 Intel, 437 tests
passed, 11 opt-in tests skipped, zero failures; the Linux and Windows jobs also
passed. npm `latest`, [GitHub Releases](https://github.com/maxzyma/berth/releases/tag/v0.4.15)
and the VS Code Marketplace publish 0.4.15. `scripts/verify-release.mjs` found
the npm archive identical to the GitHub archive and to the registry's integrity,
and the Marketplace VSIX identical to the GitHub one. Private-identifier and
credential scans of the 215 published files found nothing. The official VSIX is
installed locally, with all 33 extension payload files matching the archive
(ignoring VS Code's installation metadata). See the
[publication receipt](assets/code-review/release-0.4.15.json).

## Accepted limits

A pane whose tmux server ended without detaching its client keeps its last
status until it is attached again. Terminals other than iTerm2 show a kept
failed pane with the state last reported. The detail text appears in iTerm2's
Session Status tool and Cockpit, not on the tab.

An agent started by hand without Berth's hooks is listed within 10 seconds
rather than 2; opening or closing a terminal or acting in the view lists it
at once.

The limits of [0.4.14](release-0.4.14.md#accepted-limits) still apply.
