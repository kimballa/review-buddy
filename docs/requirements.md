# ReviewBuddy requirements

## Overview

ReviewBuddy is a local Electron app giving a curated inbox of the PRs the user reviews, replacing GitHub's notification inbox. It tracks only PRs added by hand, uses an agent to triage, summarize and watch them for updates. Core shape: a work queue. The user adds PRs, an agent sorts them into sections, and the user works through them.

## Design notes

- The app is named **ReviewBuddy**. Config/data folder name: `ReviewBuddy`.
- Electron + TypeScript + React.
- Look and feel is **cyberpunk** (neon accents, dark glassy panels, subtle glow, scanline/grid touches). Must support **light** and **dark** themes and a **follow system** preference (three-way pref: system / light / dark; default system).
- Fixed-width font: **Cousine**, bundled (Regular, Bold, Italic, BoldItalic) in `src/renderer/src/assets/fonts/` under the SIL Open Font License 1.1 (`OFL-Cousine.txt`). Each file is well under the 4 MB size limit.
- Body text font: **Hanken Grotesk** (variable, SIL OFL 1.1, from `@fontsource-variable/hanken-grotesk`), falling back to the system sans. It was chosen because it is the closest match to Claude Desktop's UI font, Anthropic Sans, which is proprietary and so is neither bundled nor referenced. Of the Google Fonts candidates compared (Inter, DM Sans, Geist, Schibsted Grotesk, and others), Hanken Grotesk best matched its letterforms (single-story `g`, `Q`, `t`, and `y`) and overall texture.

- Each PR row in the list has a **red/yellow/green CI indicator** for GitHub Actions status (via `gh pr checks` / statusCheckRollup). **Breathing** (slow pulse of opacity/glow; respect `prefers-reduced-motion`) means only "CI is running". **Color** means how the previous finished run did: green = last completed run passed, red = it failed (any failure), yellow = no completed run yet (first run); no checks at all = gray. So running after a green run breathes green, running after a red run breathes red, the first-ever run breathes yellow, and a finished run is steady green/red. Persist the last completed result per PR and update it whenever a poll sees the checks complete. Include an accessible label/tooltip (e.g. "CI running — last run passed"). CI status is refreshed by the poller; unit-test the status rollup mapping.

## Architecture and stack

- Electron, TypeScript (not JS), runs locally.
- UI: React. (Original said Mantine; Mantine is acceptable but optional — use it only if it helps the cyberpunk theme; custom CSS variables are fine.)
- Agent output is rendered as formatted markdown with syntax-highlighted code and diffs (use a strong highlighter, e.g. shiki).
- State and preferences live outside the app so a future CLI can share them.

## Storage and configuration

| What | Where | Format |
| --- | --- | --- |
| Local state | `ReviewBuddy` folder under XDG data home (`$XDG_DATA_HOME` or `~/.local/share`) | SQLite database |
| Memories | `memories/` in the config folder, and `.ReviewBuddy/memories/` in a repository checkout | Markdown, hand-editable |
| User preferences | `ReviewBuddy` folder under XDG config (`$XDG_CONFIG_HOME` or `~/.config`) | conf file (TOML or INI-like; hand-editable) |

Preferences include: default repository (used when a bare PR number is typed), theme mode (system/light/dark), per-repository personal code paths, poll interval, how long to keep Done PRs and archived conversations, agent settings.

## GitHub integration

Use the `gh` CLI for all GitHub access (no custom client). While running, poll each tracked PR in an active section via `gh` every 1–2 minutes (configurable). On change (new commit, comments, thread resolution, state change) fetch the new patch against the branch plus PR context and hand it to the agent. PRs in Done are no longer polled. Reading GitHub notifications is out of scope for v1.

## Agents

- The agent is **Codex or Claude**, one at a time, chosen with `agent_platform`. ReviewBuddy runs the user's own installed CLI through the vendor's SDK (`@openai/codex-sdk` or `@anthropic-ai/claude-agent-sdk`), so their account, skills, and plugins are available. Each platform keeps its own security model. The agent analyzes PRs and updates, writes summaries/notes, classifies sections, recommends which comment threads to close.
- Put the agent behind a small internal interface (`ReviewAgent`) so the review loop does not depend on the platform and tests can use a fake agent; the app must run and be testable with a fake agent when no agent CLI is signed in.
- JEV classification agent is v2; out of scope.
- ReviewBuddy can propose configuration changes and lasting review guidance (memories) through `ProposeConfigChange`. Only explicit approval in Proposals applies a change.

## Queue and adding PRs

A "+" button opens an add dialog accepting either a **number** (PR in the default repo) or a **GitHub URL** (repo and number parsed). On add, the agent analyzes the whole PR, decides quick work vs fuller review, and attaches a summary note. The queue can be filtered by state and by repository. Each item has a link that opens the PR on GitHub in the default browser (`shell.openExternal`, https github URLs only).

## Sections and ordering

Five sections: **Untriaged** (new, not yet classified), **Needs review**, **Quick glance** (low effort but needs attention: only a few files in the user's paths, or they reviewed already and only a few small corrections were pushed), **Waiting on author** (limbo), **Done** (out of sight, filtered to the bottom, unsubscribed). Items are ordered within a section; drag within and between sections; any section to any section, including backwards.

## Automatic updates and classification

| Event | Behavior |
| --- | --- |
| PR closed | Move to Done unconditionally |
| PR merged | Move to Done unconditionally |
| New commit | Agent reads new patch + the user's comment threads, decides classification; few corrections or several simple one-liners all implemented → Quick glance |
| New PR added | Agent analyzes whole PR, classifies quick vs full review, writes summary |

Whenever the agent reclassifies, add a note to the item: time, author who updated, new section, why.

## Canned prompts / baked-in skills

Bundled skills run on PR add and on new commits: (1) do I need to look at all (triage depth criteria below); (2) quick vs deeper look; (3) increment report — a report steering the user to parts they must review, listing specific files worth direct attention; (4) pre-screening toward automated review: questions for the implementer, recommend approve / changes required. In v1 these stay private; **the agent never posts to GitHub**. Also: decide whether the latest commit addressed all of the user's feedback; first look; follow-up look. A new conversation starts with a system prompt naming the agent as the user's code review agent, the PR, and an instruction to begin with the first-look skill. Store skill prompts as markdown files in the app.

## Triage depth

Depth is a continuum. The agent tags each PR with a shape and impact flags; a risk-weighted score yields a depth.

| Tag | Examples | Depth |
| --- | --- | --- |
| Trivial | two-line CSS fix | Don't read |
| Mechanical | refactors, moved files, mechanical framework upgrade, flaky test repair, splitting a huge test file | Don't read; agent verifies it is truly mechanical, the user hears only if something looks off |
| Complex | many files, large changes, multi-project | Read closely |
| Security, auth, permissions | anything security | Read closely |
| Schema or API endpoints | DB schema / API endpoint changes | Read closely |
| Non-standard | breaks a rule, carves exceptions, reimplements something existing | Closer look |
| Risky dependencies | major bump of core library, repo-wide addition, large/clashing tree; peripheral bumps ignored | Closer look |
| Docs agents read | agent instruction files, architecture notes, dev guides | Closer look, never safe to skip |
| Weakened tests | tests removed, coverage dropped, invariants loosened | Always escalates |

A single mild flag = needs the user but only a light look. Output scales with depth (don't-read PR = a couple of sentences). Reinvention check needs repo access/index (v1: agent runs with a local checkout path preference if configured; otherwise skip).

## Discovering PRs automatically (v2, config only in v1)

v1 provides the structured config for personal code paths (hand-editable; used by the classification prompt as context). Auto-discovery from notifications is out of scope.

## Comment thread tracking

Track resolution of comment threads the user opened on each PR; show "X of Y threads unresolved". On a new commit the agent examines new patch + threads: proposes which unresolved threads to close; for threads the author resolved, checks whether the patch really fixed it and flags it in the update summary if not.

## UI layout

Two panes. **Left**: narrow list (~2 inches) grouped by five sections; each PR is a "thick row" (2–3 lines, mobile-app-like) showing title and URL, status, X-of-Y unresolved counter, and a link opening the PR on GitHub. **Right**: wide content area for the selected PR — summary, the agent's take as markdown, and an activity feed (thread resolutions, new patches since last review, each hand-off to an agent with the agent's notes).

## Per-PR conversation

The content pane is a conversation between the user and the agent. Agent reports/summaries/update notes are messages in the thread. A text box at the bottom lets the user ask questions; the agent reads the whole backscroll and replies, and can query GitHub (via gh) and use tools. Thread renders markdown, highlighted code, diffs, inline UI cards.

### Updates while a conversation is running

Turns are short. When the poller sees a new commit/comment on a PR whose conversation is idle, start a turn with the follow-up skill. If the agent is mid-turn, don't interrupt: record new activity as pending, run one follow-up when the turn ends (several commits collapse into one covering everything since last reviewed commit). A message the user types during a background turn is queued, not lost. Everything keys off the last commit the agent has looked at, compared to the PR's current head.

## Open questions (resolve pragmatically, document choices in README)

- Front-end change closer-look criteria: leave configurable in the triage prompt.

## v1 Acceptance criteria

- `pnpm install && pnpm dev` launches the app; `pnpm build`, `pnpm typecheck`, `pnpm lint`, `pnpm test` pass.
- With a fake agent and a stubbed `gh`, unit tests cover: PR input parsing, section move rules (closed/merged → Done), drag reorder persistence, pending-activity collapse/queue logic, config/XDG path resolution, theme mode resolution.
- The UI renders in both light and dark, follows system when set to system, uses Cousine for mono and sans for body, and is visibly cyberpunk.
- App launches in Electron and a screenshot of each theme is checked by the implementer.
- README documents setup and how to enable each agent; `docs/config.md` documents the config keys.
