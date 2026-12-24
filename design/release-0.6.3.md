# Release 0.6.3

## Scope

See the [release notes](../packages/vscode/CHANGELOG.md). Clients that are
already attached are marked when the tmux hooks or the iTerm2 script are
installed and when an editor extension replaces the Berth its hooks run, so a
pane attached under an earlier Berth need not attach again (spec §7.3).

## Validation

On macOS, `npm test` ran 473 tests: 462 passed, 11 opt-in tests were skipped,
none failed. `scripts/accept-iterm2.mjs` passed its 23 checks in the isolated
iTerm2 instance. I2 covers marking clients that are already attached, and
`attached --all` with no client; V11 covers telling a replaced hook runtime
from a current one.

## Not verified

- An extension update that replaces the hooks' Berth and then marks the
  attached clients was not observed in a real editor window; the mark itself
  is covered by I2 and the replacement by V11, each in isolation.
- On the maintainer's machine the same command the hooks run was applied by
  hand to the four attached iTerm2 clients and exited zero; the pane variables
  were not read back from iTerm2.
- Everything under *Not verified* in the [0.6.2 record](release-0.6.2.md)
  still stands.
