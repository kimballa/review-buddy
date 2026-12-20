# ReviewBuddy

A local Electron app that gives you a curated inbox of the pull requests you review, and agentic support in focusing your review attention.

Requirements and scope: [docs/requirements.md](docs/requirements.md).

## Getting started

Prerequisites: Node 22.12+ (developed on Node 26), pnpm 11, the
[GitHub CLI](https://cli.github.com/) signed in (`gh auth login`, check with `gh auth status`), and
for the real agent the [Codex CLI](#enabling-the-codex-agent) installed and signed in.

### Run from source

```sh
bin/review-buddy-dev     # pnpm install, then run with live reload
bin/review-buddy-prod    # pnpm install, build, then run the production build
```

Both work from any directory. `review-buddy-dev` reloads the UI in place when you edit
`src/renderer/`, and rebuilds and restarts the app when you edit `src/main/` or `src/preload/`.
Add `-- --demo` to either one for demo mode: seeded fake PRs, a fake GitHub, and the fake agent,
with config and database in a temporary directory, so your real state is never touched.
`pnpm dev` and `pnpm demo` do the same without the install step. Checks, screenshots, and other
development tasks are in [AGENTS.md](AGENTS.md).

### Install as an app (macOS)

```sh
pnpm install
pnpm package
cp -R release/mac-arm64/ReviewBuddy.app /Applications/
```

`pnpm package` builds `release/mac-arm64/ReviewBuddy.app`, plus a `.dmg` and `.zip` of it, for
your Mac's architecture (`release/mac/` on Intel Macs). The build is not signed, so the first time macOS may refuse to open it:
right-click the app in Finder, choose **Open**, and confirm. If macOS says the app is damaged,
run `xattr -dr com.apple.quarantine /Applications/ReviewBuddy.app`.

To update, pull the latest source, quit ReviewBuddy, rerun `pnpm package`, and copy the new app
over the old one (`rm -rf /Applications/ReviewBuddy.app` first). Your config and state live
outside the app, so they are kept.

ReviewBuddy logs what it is doing (GitHub calls, polls, agent turns, config saves) to the terminal
that launched it: activity on stdout, warnings and errors on stderr. Prompts, diffs, and replies
are never logged, only their sizes, and tokens are redacted. An app opened from Finder has no
visible log; to see it, run the binary from a terminal:
`/Applications/ReviewBuddy.app/Contents/MacOS/ReviewBuddy`.

The app reads your login shell's `PATH` at startup, so `gh`, `codex`, and other tools you
installed (for example with Homebrew or npm) are found even when you launch it from Finder or the
Dock. The app does not include the Codex CLI; install it separately (see below).

## Using it

- **+** adds a PR: a number (in `default_repo`), `owner/repo#123`, or a GitHub PR URL.
- The left pane groups PRs into categories. Drag rows to reorder them or move them between any two
  sections. Closed and merged PRs move to Done automatically and stop being polled.
- **+ TAG** next to a PR's tags (in its row or the conversation header) adds your own tag (up to 32
  characters, no duplicates of its other tags in any case). Your tags show in magenta beside the
  agent's tag; hover or focus one to reveal × and remove it. Tags are stored in the state database.
- Each row has a CI dot.
  - The dot **breathes** only while CI is running. The animation stops when motion is reduced (see
    `prefers_reduced_motion`).
  - Its **color** shows how the last completed run did: green passed, red failed, yellow when no
    run has completed yet. A running PR whose previous run failed breathes red.
  - Finished runs show steadily in their own color. Gray means no checks.
- The `repo#N` text (and the full `owner/repo#N` in the conversation header) is a link that opens
  the PR on GitHub in your default browser, as does ↗. Click × below the arrow to stop tracking
  the PR. Adding it again restores its conversation, tags, and local issues.
- The right pane is a conversation with the agent: first look, follow-ups, your questions, and
  an activity feed (new commits, thread resolutions, CI results, agent handoffs, reclassifications).
  Code references in agent text, such as `service.py:38`, `src/foo.ts:120-135`, `path/x.py#L38`, or
  just `service.py`, become links with a ↗ icon when the path matches one of the PR's changed files
  (exactly, or as a unique path suffix). A line inside a diff hunk opens the PR's Files view at that
  line; a reference without a line opens the file's diff there; other lines open the file at the
  PR's head commit. Ambiguous paths, files outside the PR, and code inside fenced blocks stay plain.
  The agent does not need to write URLs.
  Press Enter to send; ⌘↵ (Ctrl+Enter on Windows/Linux) or Shift+Enter inserts a new line.
  If you send a message while the agent is mid-turn, it is queued. GitHub activity that arrives
  mid-turn becomes one follow-up turn once the current turn ends; that follow-up covers everything from the last reviewed commit to the current head.
  After a restart or a failed turn, a PR whose current head the agent has not reviewed gets one
  catch-up turn (a first look or a follow-up) on its next poll.
- Agents analyze each new PR and each later push, sort it into a section, tag it, and give you a
  short read on what changed and where to look.
- The agent can query GitHub on its own (for example with `gh`) only if you opt in to `[agent]
  network_access` (see below).
- Agents sort PRs among the four active sections; only you (or a closed or merged PR) move a PR to
  Done. Agent markdown never loads images; image links show as their alt text.

## Storage and configuration

ReviewBuddy follows XDG on every platform, so a future CLI can share the same files:

| What | Location |
| --- | --- |
| Preferences | `$XDG_CONFIG_HOME/ReviewBuddy/config.toml` (default `~/.config/ReviewBuddy/config.toml`) |
| State (SQLite, via `node:sqlite`) | `$XDG_DATA_HOME/ReviewBuddy/state.sqlite` (default `~/.local/share/ReviewBuddy/state.sqlite`) |

Config keys are documented in [docs/config.md](docs/config.md).

## Enabling the Codex agent

The Codex agent uses App Server from your installed Codex CLI. ReviewBuddy looks up
`[tools] codex_path` first, then `codex` on your login shell's `PATH`. It uses your normal Codex home
(`~/.codex`), so it shares your login, config, skills, and plugins. Its threads are saved in
`~/.codex/sessions`. To enable it:

1. Install the Codex CLI (`npm install -g @openai/codex` or `brew install codex`) and keep it up
   to date; check it with `codex --version`.
2. Run `codex login` once (check with `codex login status`).
3. Keep `[agent] kind = "codex"` (the default).
4. Optionally set `working_directory` under `[repos."owner/repo"]` to a dedicated checkout of that repo.

If ReviewBuddy cannot find `codex`, each agent turn fails with a note in the conversation saying
so; install it or set `[tools] codex_path` (find it with `which codex`) and restart ReviewBuddy.

**Prompt-injection risk:** the agent reads PR descriptions, comments, and patches written by other
people, and text in them can try to instruct it. Codex commands run without escalation prompts. The Auto switch
only affects ReviewBuddy tools and leaves the Codex sandbox unchanged. By default the agent is `read-only` with network off. ReviewBuddy fetches
patches with `gh` itself and puts them in the prompt, so this costs little. A prompt-injected diff
therefore cannot make the agent run your authenticated `gh` to post to GitHub.

To let the agent query GitHub itself, opt in with `sandbox_mode = "workspace-write"` and
`network_access = true`. Also set `github_token` to a **read-only fine-grained token**, so the
agent's `gh` calls use that token instead of your own login. Point `working_directory` at a
dedicated checkout used only by ReviewBuddy, not your everyday working tree.

ReviewBuddy starts App Server on the first turn. Development installs can use the npm Codex CLI
when Codex is absent from PATH. Failed turns show a warning in the PR conversation.
Set `kind = "fake"` to use canned replies.

## Customizing reviews

Filter by **mine** to see PRs you authored. Click the ellipsis on a handoff to see the template
used for that turn. Open **Settings → Prompts directory** to edit prompts. ReviewBuddy restores
missing files on startup and keeps your changes. Codex runs in the [runtime](runtime/.agents/skills/)
directory so it can discover the bundled skills alongside your personal skills. The
**ReviewBuddy-agents** Codex project groups conversations from the source checkout and the
packaged app, which uses `$XDG_DATA_HOME/ReviewBuddy/runtime`. Read-only conversations start
directly in their runtime directory without creating a Git worktree.

Use **Settings → Review agents** to add specialist reviewers. After the first look, ReviewBuddy
chooses reviewers by trigger and incorporates their findings. Click a reviewer’s name or use the
conversation menu to open their review in a tab. You can also ask for a specialist in chat,
including a one-off review without configuring it first. The menu shows native Codex child threads
and their status when ReviewBuddy runs through App Server.

**Issues** tracks findings locally for each PR. Discuss attaches a finding to the main conversation
(Cmd/Ctrl+Enter sends it). Post comment opens an editable GitHub draft for you to confirm.
**Auto** lets agents change local issues and launch reviewers across PRs for this session.
Changes to user-created issues always require approval except for status-only edits. The original
author stays on the issue. GitHub posting always requires confirmation.

Under **Edit config → Agent**, set the reviewer limits per turn. The soft limit (default 3)
controls automatic first-look launches and how many chat launches Auto permits before asking.
The hard limit (default 8) rejects additional launches. In TOML, set `reviewer_soft_limit` and
`reviewer_hard_limit` under `[agent]`.

Specialists in a turn share one patch. When a newer revision arrives, ReviewBuddy gives them
60 seconds to finish and allows another 30 seconds for the main agent to wrap up. If chat triage
is interrupted, ReviewBuddy keeps the patch context and completed reports until it can finish
triage. Interrupted specialists can be requested again.

When an agent has questions for the implementer, the card offers **Post as comment…**: an editable
draft opens in a dialog, and **Post comment** sends it with `gh pr comment` under your account, only
after you confirm.

Tell ReviewBuddy about a lasting preference, such as “I own src/orders/.” It can use
`ProposeConfigChange` to suggest personal code paths for that repository, a default repository,
or a polling interval. Changes wait for your approval in **Proposals**, even in Auto mode.

Agents return structured `reviewbuddy-classification`, `reviewbuddy-questions`, and
`reviewbuddy-config-proposal` fenced JSON blocks. ReviewBuddy applies them (moves the PR, records a
reclassification note, queues proposals) and renders them as inline cards.
