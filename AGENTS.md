# AGENTS.md

Berth discovers terminal coding agents in tmux and presents them in VS Code.
Agent session recovery requires verified identity, profile and launch options.

Hand-maintained; `CLAUDE.md` is a link to this file.

## Read before

| Task | Read |
|---|---|
| Anything | [README.md](README.md) — pieces and directory layout |
| Deciding or changing behaviour | [design/spec.md](design/spec.md) |
| Writing code or tests | [design/implementation.md](design/implementation.md) — stack, formats, test isolation, acceptance cases |
| Checking behaviour inside a real iTerm2 | [design/manual-acceptance.md](design/manual-acceptance.md), I5 — an isolated instance exists; `scripts/accept-iterm2.mjs` drives it |
| Placing new content | [.claude/rules/carriers.md](.claude/rules/carriers.md) |
| Writing anything that will be committed | [.claude/rules/de-identification.md](.claude/rules/de-identification.md) |

## Before proposing or building anything

Check the change against the four positions of the philosophy at the top of
[spec §2](design/spec.md#2-goals). If it conflicts with one, stop and tell the
maintainer which position and why; do not work around it or reinterpret the
position to fit. Changing a position is the maintainer's decision and edits the
spec first.

## Easiest to get wrong

Each is defined in the spec; listed here because it is easy to miss.

1. Frontends hold no session logic; every decision is made in the core (spec §5–7).
2. Passive discovery does not change agent configuration. Hook installation and
   conservative legacy-hook upgrades follow the explicit boundaries in spec §9.
3. No directory layout is assumed anywhere — not in code, tests or docs (spec §9).
4. Use the terms of spec §4 with one meaning each — Berth session, Berth
   session name, Berth session ID, agent session, agent session ID, agent
   session name, label, binding. "Session" alone means a Berth session; the
   agent's own session is always an agent session. Earlier spellings
   (`conversation`) appear only in `packages/core/src/compat/legacy-names.ts`.
5. A Berth session name is an address, not an identity or a label. State is kept by
   Berth session ID or agent session ID, and rows show the label the core computes
   (spec §4.4, §9).
