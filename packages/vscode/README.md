# Berth for VS Code

Find terminal coding agents and return to the right agent session inside VS Code.

- **Sessions** groups work by folder and shows product identity, attention state
  and verified terminal connections. **Find a Session** searches names, titles
  and folders; details provide Copy controls for full values. Unread completion
  uses a blue title and circle-check; working and waiting take precedence. Hover
  shows available event times without adding timestamps to list rows.
- **Persistence** keeps agents running in tmux when a terminal or editor closes.
  Startup recovery uses the workspace recorded at successful attachment. Legacy
  records stay available for manual opening.
- **Recovery** requires a bound agent session ID. Berth distinguishes a resume
  request from a matching agent acknowledgement, failure and no confirmation.
  Missing IDs or executables do not silently create a new agent session.
  **Retry Recovery** and **Choose Recovery Folder** provide explicit next steps.
- Installation and upgrades preserve your current view and layout. Hook setup and
  the optional layout are available when you choose them; inventory refresh does
  not prompt you to install hooks. Existing agent session records are completed
  automatically when a verified agent event supplies the missing identity. Updates
  can complete an unchanged legacy Berth Codex hook installation; customized hooks
  are preserved and Codex hook trust remains under your control.
- **Diagnose Problems** explains missing prerequisites, hooks and recovery limits.
- **Check Recovery Readiness**, in the right-click menu (also in stopped-session details),
  explains what prevents that agent session from being recovered and offers
  applicable repairs. Checking never restarts the agent or clears an unverified
  binding. Running sessions keep these recovery risks in details.
  Hook installation uses the bundled runtime, independent of a global CLI PATH.
- **Notifications** identify sessions that need attention. The optional
  **Create Agent Layout Profile** opens native profile import without changing
  your current settings. **Switch Layout Profile** lets you select your usual
  profile again. Create the profile from a local window before using it remotely.
  In the import review, choose **Extensions → Default** to reuse extensions
  installed in Default, including an offline VSIX; copying template extensions
  may require Marketplace access. Earlier in-place layout backups remain
  available through **Inspect Earlier Layout Backup** for manual recovery.

Requires tmux 3.0 or later on the machine where the workspace runs. Remote
workspaces use that host's tmux and state. Native host and agent-version
acceptance is tracked in the repository's product review; implementation support
alone is not a verified compatibility claim.

Codex clients using a shared daemon may remain unbound when no verified current
agent session signal is available. Working activity and a temporary visible-prompt
preview can still appear, but do not establish an identity or enable exact recovery.
Passive discovery does not change Codex configuration or your launch scripts.

See the [product review](https://github.com/maxzyma/berth/blob/main/design/product-review.md)
and [release notes](https://github.com/maxzyma/berth/blob/main/packages/vscode/CHANGELOG.md)
for tested scope and remaining limits.
