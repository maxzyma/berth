# Release 0.6.3

## Scope

See the [release notes](../packages/vscode/CHANGELOG.md). Clients that are
already attached are marked when the tmux hooks or the iTerm2 script are
installed and when an editor extension replaces the Berth its hooks run, so a
pane attached under an earlier Berth need not attach again (spec §7.3).

## Validation

On macOS, `npm test` ran 474 tests: 463 passed, 11 opt-in tests were skipped,
none failed. `scripts/accept-iterm2.mjs` passed its 23 checks in the isolated
iTerm2 instance. I2 covers writing the variables to iTerm2 clients that are
already attached, leaving origin and other clients alone, and an unavailable
tmux; V11 covers an extension that replaces an earlier hook runtime, installs
its first one, or finds it current.

An independent review of the first version of this change found that it ran
the whole attachment step for every client, which set a session's origin to
`iterm2` without any attachment, could fail an installer when tmux was
missing, and waited for the state lock once per client. The released code
writes only the pane variables, under one lock, and reports no failure. The
corrected code was not reviewed again.

On the maintainer's machine the hooks' own command, run by hand for the four
attached iTerm2 clients, left each pane with the server identity and Berth
session ID that tmux reports, read back from iTerm2. It also changed one
session's origin, which was restored; that is the defect described above.

The VS Code integration suite ran in an isolated VS Code 1.151.1 that started
with an earlier hook runtime in its storage: 5 tests passed, 1 is pending,
none failed, and activation replaced that runtime with the extension's own.

## Not verified

- In a real editor window only the replacement of an earlier hook runtime was
  observed. That the marking which follows reaches an iTerm2 pane was not: the
  integration instance has no iTerm2 client.
- Everything under *Not verified* in the [0.6.2 record](release-0.6.2.md)
  still stands.
