# Changelog

## 0.6.3

### iTerm2

- Panes that were attached before an upgrade no longer need to be attached again. `berth tmux install`, `berth iterm2 install` and an extension that replaces the Berth its tmux hooks run now write the pane variables to every attached iTerm2 pane, and change nothing else about the session. Until 0.6.2 only a new attachment wrote them, so a pane attached earlier kept the variables of the version it was attached under and was not returned after a tmux server loss.

## 0.6.2

### iTerm2

- After iTerm2 restarts, restored panes return to their sessions again. The script asked each restored shell for its prompt once, before most shells had started; it now keeps asking for up to ten seconds.
- A pane follows its session by Berth session ID. A renamed session is still found, and another session that later takes the name is not offered the pane.
- A pane whose session no longer exists and was not saved says so once on its screen and is no longer tied to it.
- A restored pane whose shell reports no prompt of its own is never typed into and says once what is missing: iTerm2 shell integration. Prompt marks that iTerm2 restored with a window's earlier contents no longer count as a ready prompt. `berth iterm2 install` and the extension state the requirement when they install the script.
- The script ends with iTerm2 also when iTerm2 goes away while panes are being restored.
- To get this, run `berth iterm2 install` again, or accept the extension's reminder, and restart iTerm2. Reload each VS Code window once, so the tmux hooks run this version and mark panes with their session ID.

### Setup

- `berth doctor` and the extension's setup reminder report an iTerm2 script that an earlier Berth wrote.
- `berth doctor` reports tmux hooks that still run an earlier Berth, as they do after an extension upgrade until its window is reloaded.
- `berth version` prints the version.

## 0.6.1

### iTerm2

- While iTerm2 stays open, a pane whose tmux server ended under it returns to its session within about a second, and its agent resumes its agent session. A pane you detached, or whose session ended, stays at its shell. A prompt that already has text is left alone.
- To get this, run `berth iterm2 install` again and restart iTerm2, then attach each open pane once more so it records its tmux server. It needs iTerm2 shell integration, as automatic reattachment at startup does.
- A launcher that hides the tmux client's exit status keeps its panes from returning this way; they still return when iTerm2 starts.
- The script Berth installs now runs for as long as iTerm2 does and ends with it.

### Recovery

- After a tmux server was terminated in order, its sessions can be restored at once. Earlier, recovery was held for up to 65 seconds.

## 0.6.0

### Changed names: update scripts and configuration

Berth now calls the agent's own session an *agent session*; it used to say *conversation*. A *session* alone is still a Berth session. Bindings in tmux and in snapshots that an earlier Berth wrote are read and moved to the new names; nothing is written or output under the old ones.

- `berth ls --json` rows carry `agentSessionId` and `agentSessionName` in place of `conversation` and `conversationTitle`.
- `berth stamp` takes `agentSessionId=…` in place of `conversation=…`.
- A resume template in `config.toml` uses `{agent_session_id}` in place of `{conversation}`.
- The `berth doctor` finding `conversation-unbound` is now `agent-session-unbound`.

### Antigravity CLI replaces Gemini CLI

- Berth supports Antigravity CLI (`agy`) and no longer supports Gemini CLI. Gemini CLI sessions and hooks are not converted.
- `berth hooks install antigravity` writes the hooks and the CLI's `title` command together. Working, waiting for approval and idle come from the state the CLI reports through that command; done comes from its `Stop` hook. A cancelled turn returns to idle. If you already have a `title` command of your own, Berth replaces nothing, installs nothing and says so.
- Of what the CLI reports, Berth reads the state, the pending approval, the agent session ID and its title, and stores nothing else.
- This path was published without a run against a real Antigravity CLI; see the release record.

### Side bar

- Actions happen in place. Double-click a row to rename it there. A new session's agent is chosen from a list at its group. A reminder is picked from a submenu: in 30 minutes, 1 hour, 3 hours, or tomorrow at 9:00.
- Details show the agent session ID on its own line with a copy button, and the readiness findings of that row with their repair action. **Copy Berth Session Name** is in the row menu.
- The filter shows every match, including rows past **Show more**; Escape clears it.

## 0.5.4

### Preview, off by default

- With `unified_names = true`, every place Berth for VS Code names a session now shows the same label as its row: details, the session picker, notifications, prompts and confirmations. Details add the session name on its own line when it differs, and the rename prompt starts from the title.

### Recovery

- Versions of Berth that share one snapshot no longer drop each other's fields: rewriting a session's record keeps what a newer Berth recorded there. A session whose identity an older Berth dropped gets it back from an earlier kept snapshot when it is restored.

## 0.5.3

### Preview, off by default

- One name for a session everywhere, kept apart from what identifies it. With `unified_names = true` in Berth's `config.toml`, a side bar row shows the title you gave its conversation, or the title Claude Code generated (in secondary text) when you gave none, and the terminal title shows the same. Pins are kept under an identity that stays with the session through a rename, `/clear` and a restore. Other places that show a session name, and other kept state, still use the session name; that is why it is off by default. Sessions restored from a snapshot that an older Berth wrote get a new identity.

### Fixes

- The subtitle skips lines of punctuation alone, so a message that opens with a quotation mark before pasted text no longer shows as `"`.

## 0.5.2

### Names

- A session and its conversation have one name. The title you give a conversation is the source and the session name follows it: after `/rename` in Claude Code the session takes the new title with your next message, and a session that resumes another conversation takes that conversation's title, or returns to its default name when the conversation has none. Renaming in Berth still renames the conversation; whichever naming happened last holds. Pins, unread marks, reminders and open terminals follow the session. This applies to Claude Code sessions Berth creates from this version on.
- A default session name such as `project-2` is no longer written into the conversation as its title, and recovery no longer passes the session name to the agent, so neither replaces a title you set.

### Fixes

- A conversation resumed in a new session no longer shows the "hooks are not reporting" warning for messages sent before the session existed.

## 0.5.1

### Recovery

- A restored agent session closes when you exit it. Before, a session whose start hook had not arrived kept its pane as "Pane is dead" after a clean exit, however long it had been in use. The pane is now kept on any exit only for the first minute after the resume command, so a resume that ends at once still shows why; after that only a failed exit keeps it.
- A restored session whose start hook was lost is confirmed by the next event that carries the expected conversation ID, instead of staying "waiting for the expected conversation".

## 0.5.0

### Workspace folders

- Opening or starting a session in a folder outside the window's workspace adds that folder to the workspace, so its files are in the Explorer beside the session. A window that already has a multi-root workspace gains the folder at once. A single-folder window becomes an untitled multi-root workspace: terminals, editors and unsaved documents stay as they are, but VS Code restarts extensions once, so Berth asks first (*Add*, *Always Add*, *Not Now*). `berth.workspace.addFolders` chooses `ask`, `always` or `never`.
- Pins, reminders, folder order and restore ownership follow the window into its new workspace, and a workspace keeps them when folders are added later.
- Berth never removes a folder, never opens another window for this, and adds nothing on its own: only your action on a session does. Remote windows that are not yet multi-root are left as they are, because VS Code reloads them instead.

### Sessions view

- Pinned sessions have their own *Pinned* section above the folders, as Codex keeps pinned chats above its projects. A pinned row names its folder after the session name.
- With several workspace folders, each has a letter tile and the folders inside it show the same letter and colour, so you can tell which workspace folder a group belongs to wherever you have dragged it. The folder the window was opened on keeps the home mark; other workspace folders have the Explorer's root-folder mark.
- By default each workspace folder is followed by the folders inside it.

## 0.4.15

### iTerm2

- Agent state is reported as iTerm2 session status with the status words `working`, `waiting`, `done` and `error`, so iTerm2's Session Status tool, Cockpit and status notifications rank and list agent panes, those waiting for you first. A working or waiting pane has a dot; a done or failed one shows the word alone, so iTerm2 3.7 lists it as idle rather than working. The note of a waiting session moved from the tab subtitle to the status detail.
- A pane that stops showing an agent session no longer keeps its last status: detaching, or switching to a session without an agent, clears it.
- An agent that failed and kept its session shows `error` with how it ended.
- A session started under an earlier version no longer repeats its state in the tab title.

### Sessions view

- Berth no longer freezes when a terminal stops reading. State is written to each attached terminal; a terminal nobody reads, such as one VS Code could not reconnect after a reload, used to hold that write, and the state lock with it, for as long as it stayed unread. Meanwhile every click failed with "Another Berth operation" after five seconds and agents waited on their hooks. The write no longer waits. This fault dates from the first release that showed state on terminals.
- A terminal that never reports a process ID no longer keeps "Terminal identification is still in progress" up for good, or adds a wait to every click: after 5 seconds it stops counting.
- This window's folder always leads the list, with a home mark that sets it apart from the other folder marks. A saved folder order applies to the groups below it.
- A session's details no longer stay open after the pointer leaves when a key was pressed after clicking its row.
- Clicking a stopped session whose folder no longer exists says so and offers Choose Recovery Folder and Forget Session, instead of an error showing only a path.
- A failed refresh no longer puts the command line above the list. One line below the list says the list is the last one read, with Retry and a dismiss button; the error text is in its hover.
- A live session that shares its name with a stopped conversation waiting to be restored no longer makes Berth take a full snapshot, with every session's scrollback, on every refresh.
- Refreshing costs less. Looking for agents started by hand and the Claude activity check run at most once in 10 seconds per tmux server, whatever the number of windows, instead of every 2 seconds in each window; they still run at once when a terminal opens or closes or you act in the view. An agent started by hand without Berth's hooks is listed within 10 seconds.
- Clicking a session shows its terminal first and checks terminal ownership after.
- Clicking a session no longer takes a full snapshot each time; one is taken only when the click changes what the session records.

## 0.4.14

### Recovery

- Sessions closed while the computer shuts down come back after the restart. Before, an agent the shutdown ended moments ahead of tmux could be recorded as ended on purpose and left out of recovery. A session now counts as ended on purpose only when its tmux server is still running a minute after the session closed.
- An agent that exits with an error or is killed keeps its session: the row shows a failed recovery with the exit status, and Retry Recovery brings the conversation back. A clean exit closes the session as before. This applies to sessions created or recovered from this version on.

### iTerm2

- An iTerm2 tab shows state once, in its tab status; the tab title carries the session name alone. `berth doctor` reports iTerm2's own Claude Code hooks when they write the same tab status.

## 0.4.13

### Session list

- Sessions now order by the last message Berth recorded: a prompt you sent, or the agent's reply or request. Opening or attaching to a session no longer moves it, and answering a waiting session keeps its place. Sessions without hooks follow in name order.
- Remind Me Later brings a session back in 30 minutes, 1 hour, 3 hours or tomorrow at 9:00: it becomes unread and a notification names it. A clock mark shows a pending reminder; Cancel Reminder removes it.
- A Claude Code session whose hooks stopped reporting shows a warning mark. It is still using hook configuration it loaded earlier; restarting the session loads the current one.
- When two running sessions hold the same agent conversation, both show a warning: two processes writing one conversation can lose messages. The session that switched to it last keeps it for recovery and renaming; the other shows a binding conflict and is skipped by recovery.
- Pin, reminder and warning marks sit beside the terminal location icon, and session details close when the editor window loses focus.

## 0.4.12

### Session list

- Sessions in each folder now list the most recently active first, like a project's threads in Codex. Activity is the latest input or output in the tmux session or the agent's last recorded state change; stopped sessions follow, and ties keep natural name order.
- Each folder shows five sessions. Show more adds ten at a time and carries the waiting or unread mark of a session it hides; collapsing the folder returns it to five.
- Pin keeps a session first in its folder, outside the five-session limit. Pins are saved per workspace and follow a rename.
- Mark as Unread puts a running agent session back in Go to Next Session Needing You.
- Find a Session lists sessions in the same order as the sidebar.

## 0.4.11

### Layout

- Session tabs no longer show `$(loading~spin)` as text while an agent works. The Berth layout used to add `${progress}` to terminal tab descriptions, which VS Code draws as an icon only in the terminal panel, not on the editor tabs where Berth opens sessions. State still shows through the ●, ◐ and ✓ in tab titles. A Berth Profile prepared by an earlier version drops that description once, only while it still holds the value Berth wrote.

## 0.4.10

### Startup

- After a window reload the session list appears as soon as Berth confirms its environment, about two seconds sooner with fifteen sessions. Startup restoration and discovery then update it in place instead of leaving the list empty.

### iTerm2

- The setup reminder now also offers to switch an installed iTerm2 integration that runs another or a removed Berth installation, such as an older standalone CLI, to this extension's Berth. An iTerm2 integration installed from VS Code now runs correctly; before, its editor runtime did not start as Node.

## 0.4.9

### Hook setup

- Agent hooks that run another Berth installation, such as an older standalone CLI, are now offered a switch to this extension's Berth, as tmux hooks already were. Until you switch, those hooks keep handling agent events with the older Berth, so fixes in newer releases do not reach them. Declining is remembered until the hooks point somewhere else.

## 0.4.8

### Conversation identity

- An agent that a session's agent starts inside itself, such as a non-interactive `claude -p` run, no longer takes over the session. Before, its hooks could replace the session's conversation, so recovery after a reboot would have resumed that short run instead of your conversation, and its prompt and missing completion left a stale topic and a working state.

### Session details

- The hover card opens after VS Code's own hover delay (`workbench.hover.delay`, 1.5 s on macOS by default) unless you set `berth.hover.delay`.
- Clicking a session row no longer opens its hover card once the pointer leaves, or keeps it open; keyboard focus still opens details.
- Text in the hover card uses the width that its Copy buttons used to leave empty; the buttons sit in a column under the close button.

## 0.4.7

### Fewer, clearer menu entries

- A session's context menu has one *Open* entry. *Show Session* and *Open in This Window* did the same thing; key bindings to either command keep working.
- A stopped session shows *Choose Recovery Folder*, *Choose Recovery Profile* or *Review Recovery Options* only when it needs that repair: its folder is gone, its profile is unknown, or its saved options need review. *Check Recovery Readiness* still lists every blocker.
- *Inspect Earlier Layout Backup* appears in the command palette only if you used the earlier in-place layout.
- *Refresh* stays in the sessions view's menu and leaves the command palette; the view already updates on its own.

## 0.4.6

### Setup

- Check host dependencies before creating a session, with guided repair through existing package managers. Diagnose Problems shows every check.
- Offer agent and tmux hooks when they start to matter: after startup for agents running in sessions, and after creating an agent session. One notification; your answer is remembered.
- tmux hooks installed from VS Code run the extension's own Berth, so extension updates reach them. Berth repairs hooks that point to a removed installation.
- The standalone CLI is optional for VS Code users.

### Sessions

- Create sessions faster: the core creates in about 200 ms with a dozen sessions, and inspects the selected launcher in the same step.
- Session names accept CJK and other characters tmux keeps. Rename explains a refused name while you type and suggests a fixed one.
- Renaming a session renames the agent's conversation where the agent allows it: Codex through its app server; Claude Code, Qoder and OpenCode through their hooks; launch and resume through `--name`. Berth offers Copilot and Kimi Code their own rename command and types it only after you confirm. Gemini and Cursor keep their own titles.
- Reorder folder groups by dragging a header, with Alt+Up/Down, or with Move Folder Up/Down. Berth saves the order per workspace; Reset Folder Order restores the default. The New Session folder picker follows the same order.
- Exited sessions leave the list sooner, and the selection follows the active terminal.

### Fixes

- A window reload no longer reports that another restore is running. The editor waits at most 5 seconds for the state lock and names the process holding it.
- Berth keeps the agent metadata a custom launcher stamps, even when it arrives while Berth waits for the state lock.
- Keyboard focus stays on a folder header while you reorder it, and dropping a header outside the list inserts nothing.

## 0.4.5

### Activity and session details

- Show unread completion with a blue normal-weight title and a circle-check icon. Working and waiting take precedence over old unread decoration.
- Show available turn-start, waiting and completion times in hover details, including local date/time and a copyable timestamp. Keep the session list and natural ordering unchanged.
- Use validated hook events and native event timestamps; do not substitute polling time or infer completion from a quiet terminal.

### Codex discovery

- Detect working activity from a recognized live TUI without requiring a conversation ID. When verified task text is absent, use a temporary visible-prompt excerpt with its source identified in hover.
- Verify an existing complete native session-ID footer against the running client, profile and root rollout before binding. Support the npm launcher and native codex-tui rollout variants.
- Preserve remote-server and no-daemon launch options during recovery.
- Complete recognized legacy Berth two-event hook installations while preserving unrelated or customized configuration. Codex still requires native hook trust review; Berth does not grant trust.

### Upgrade notes and limits

- Clarify VS Code session management, optional iTerm2 reattachment and the evidence required for conversation recovery in public documentation.
- Reload VS Code after updating. Existing custom launch scripts remain independent of Berth.
- The passive observer does not change Codex configuration or launch arguments. A visible-prompt excerpt disappears when it is no longer visible and is never used for recovery.
- Exact conversation binding and automatic recovery remain unavailable for unbound shared-daemon Codex clients without a current identity signal. Working activity and prompt preview do not close this gap.
- Qoder missed-start support remains deferred. Broader native reload, cross-host and accessibility acceptance remains open.

## 0.4.4

### Terminal persistence

- Allow Berth Editor terminals to survive window reloads when VS Code terminal persistence is enabled.
- Reclaim restored Berth terminals using their owner identity and live tmux attachment before startup navigation creates a new view.
- Keep user-created and other-window terminals outside this restoration ownership.

### Connection indicators

- Keep the host icon fixed at the right edge, with activity in a stable slot to its left.
- Replace the extra-connection number with a compact stacked marker. Hover details list every connection and its terminal identity.
- Preserve the distinct current-window dot and light/dark theme behavior.

### Upgrade notes and limits

- Reload VS Code after updating. Terminals created by earlier versions with persistence disabled must be reopened once through Berth; subsequent reloads can restore the new terminals.
- Respect VS Code terminal persistence settings; Berth does not change them. Native reload behavior still awaits manual acceptance.
- Custom launch scripts remain independent of Berth; session discovery must not require a Berth-aware launcher.
- Older Codex hook installations may lack working/prompt events. Such sessions can appear connected while activity and the second-row summary remain unavailable; this release does not repair that integration gap.
- Passive conversation binding for already-running unbound Codex shared-daemon sessions remains a known limitation. Live terminal attachment is usable; exact recovery requires a verified binding. Qoder missed-start support remains deferred.


## 0.4.3

### Terminal navigation

- Open sessions in dedicated Berth Editor terminals without switching another session.
- Hand off existing connections in this VS Code window only after the Editor attachment is confirmed; preserve other sessions and external clients.
- Open external sessions directly in the Editor without an extra confirmation dialog. Repeated selection reuses the existing Berth view.
- Share current-folder and choose-folder creation through one Editor toolbar entry and the sidebar.

### Interface and discovery

- Keep connection icons and activity on the first row; show optional conversation context on the second row with more spacing.
- Use distinct terminal-host artwork, a transparent VS Code mark, a smaller working indicator and reduced-motion support.
- Replace the Berth brand mark and separate it from the new-session action icon.
- Improve connection counts, process identity compatibility and native waiting-state reconciliation.
- Rename the setup diagnostic entry to Diagnose Problems.

### Upgrade notes and limits

- Reload VS Code after updating. Selecting an existing local session transfers its unowned local connections into the Berth Editor; explicit side views and external connections remain.
- Already-running, unbound Codex shared-daemon conversations still lack verified passive terminal-to-thread mapping. Live tmux attachment works; exact recovery after process loss requires a verified conversation binding.
- Qoder missed-start binding remains deferred. Native editor, onboarding/upgrade and OS-notification manual acceptance remains incomplete; this release proceeds with the maintainer’s authorization.

## 0.4.2

### Session management

- Distinguish the selected row, active terminal and sessions attached to this window.
- Keep natural session ordering and show conversation titles when available.
- Verify conversation IDs, producer processes and profiles before recovery. Preserve saved conversations when recovery fails.
- Fill missing bindings from verified turn events for Claude Code, Codex CLI, Gemini CLI, OpenCode, GitHub Copilot CLI, Cursor CLI and Kimi CLI.
- Recover launch options and host ownership without selecting another conversation by directory or name.

### Interface and setup

- Keep session details open while moving the pointer into them; copy individual values from the card.
- Remove internal recovery diagnostics from live-session details. Explicit recovery checks remain available from the context menu.
- Use product-specific agent icons with recorded sources and licenses.
- Create a separate native VS Code layout Profile instead of overwriting the current layout settings.
- Reduce startup and upgrade prompts; installation and recovery repairs remain explicit actions.

### Upgrade notes and limits

- Existing terminal sessions keep running. Reload the editor after updating the extension.
- Automatic recovery requires an exact conversation ID and its profile. Older records may need explicit recovery setup.
- Installing hooks does not identify every already-running conversation immediately. The agent must execute a supported event or expose verified native identity evidence.
- Passive Codex binding supports a process holding its own rollout file; shared-daemon TUI mapping is not supported yet.
- Qoder has no new missed-start binding support in this release.
