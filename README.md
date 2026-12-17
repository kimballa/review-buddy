# ReviewBuddy

A local Electron app that gives you a curated inbox of the pull requests you review. You add PRs
by hand; an agent triages them into sections, summarizes them, and watches them for new commits,
comments, and CI changes. Nothing is ever posted to GitHub.

Requirements and scope: [docs/review-buddy-requirements.md](docs/review-buddy-requirements.md).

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

### Continuous integration

GitHub Actions (`.github/workflows/ci.yml`) runs typecheck, lint, and the unit tests on every pull
request to `main` and on pushes to `main`. Pull requests run the workflow as it is on `main`
(`pull_request_target`), so a PR cannot change its own checks. Because that trigger runs PR code
with the main repository's context, the job has a read-only token, uses no secrets, keeps no git
credentials, and never pastes PR-controlled text into shell commands. Changes to the workflow take
effect once they are merged to `main`.

## Using it

- **+** adds a PR: a number (in `default_repo`), `owner/repo#123`, or a GitHub PR URL.
- The left pane groups PRs into Untriaged, Needs review, Quick glance, Waiting on author, and Done.
  Drag rows to reorder them or move them between any two sections. Closed and merged PRs move to
  Done automatically and stop being polled.
- **+ TAG** next to a PR's tags (in its row or the conversation header) adds your own tag (up to 32
  characters, no duplicates of its other tags in any case). Your tags show in magenta beside the
  agent's tag; hover or focus one to reveal × and remove it. Tags are stored in the state database.
- If `gh` is missing or not signed in, a banner under the top bar says so. Run `gh auth login` in
  a terminal, then click **Check again** on the banner; it goes away once `gh` works, and the next
  poll rechecks on its own too. × hides it, but it comes back the next time a Sync or an added PR
  fails the same way.
- Hovering or keyboard-focusing a control shows its tooltip after a short delay.
- Drag the divider between the panes (or focus it and use the arrow keys) to resize the queue,
  from 220px up to 40% of the window. Double-click it to reset. The width is saved as `[window] list_width`.
- The window's size, position, and maximized state are saved in `[window]` as you change them and
  restored at launch. Saved bounds that are too small or mostly off the connected displays are
  ignored, and the window opens at the default size. Demo mode always uses the default size.
- Each row has a CI dot.
  - The dot **breathes** only while CI is running. The animation stops when motion is reduced (see
    `prefers_reduced_motion`).
  - Its **color** shows how the last completed run did: green passed, red failed, yellow when no
    run has completed yet. A running PR whose previous run failed breathes red.
  - Finished runs show steadily in their own color. Gray means no checks.
  - The tooltip and accessible label say the same thing, for example "CI running — last run passed".
  - The result of the last completed run is stored per PR and updated when a poll sees all checks
    complete.
- Each row also shows how many of your review threads are still unresolved. The `repo#N` text
  (and the full `owner/repo#N` in the conversation header) is a link that opens the PR on GitHub
  in your default browser, as does ↗.
- The right pane is a conversation with the agent: first look, follow-ups, your questions, and
  an activity feed (new commits, thread resolutions, CI results, agent handoffs, reclassifications).
  Code references in agent text, such as `service.py:38`, `src/foo.ts:120-135`, or `path/x.py#L38`,
  become links with a ↗ icon when the path matches one of the PR's changed files (exactly, or as a
  unique path suffix). A line inside a diff hunk opens the PR's Files view at that line; other
  lines open the file at the PR's head commit. Ambiguous paths, files outside the PR, and code
  inside fenced blocks stay plain. The agent does not need to write URLs.
  Press Enter to send; ⌘↵ (Ctrl+Enter on Windows/Linux) or Shift+Enter inserts a new line.
  If you send a message while the agent is mid-turn, it is queued. GitHub activity that arrives
  mid-turn becomes one follow-up turn once the current turn ends; that follow-up covers everything from the last reviewed commit to the current head.
  After a restart or a failed turn, a PR whose current head the agent has not reviewed gets one
  catch-up turn (a first look or a follow-up) on its next poll.
- ReviewBuddy fetches GitHub data itself. The prompt for each turn carries the patch, the PR
  description, and your review threads (path:line, resolved state, comment text). Long text is
  truncated with a note. The agent can query GitHub on its own (for example with `gh`) only if you
  opt in to `[agent] network_access` (see below). If the base branch was merged in or the branch
  was rebased since the last review, the follow-up gets the whole PR patch with a note, not an
  increment that would mix in base-branch changes.
- Agents sort PRs among the four active sections; only you (or a closed or merged PR) move a PR to
  Done. Agent markdown never loads images; image links show as their alt text.
- **Proposals** lists config changes the agent suggested. Approving one writes it to your config.

## Storage and configuration

ReviewBuddy follows XDG on every platform, so a future CLI can share the same files:

| What | Location |
| --- | --- |
| Preferences | `$XDG_CONFIG_HOME/ReviewBuddy/config.toml` (default `~/.config/ReviewBuddy/config.toml`) |
| State (SQLite, via `node:sqlite`) | `$XDG_DATA_HOME/ReviewBuddy/state.sqlite` (default `~/.local/share/ReviewBuddy/state.sqlite`) |

The config file is created with comments on first launch. ReviewBuddy rewrites it when you change
the theme, window size, or queue width, or approve a proposal. It first re-reads the file, so values you edited while the app was
running are kept and only the changed key differs, but comments you added by hand are dropped. If
the file is not valid TOML, ReviewBuddy runs on defaults and shows a warning. Until you fix the file,
it refuses to save changes rather than overwrite it.

| Key | Default | Meaning |
| --- | --- | --- |
| `default_repo` | `""` | `owner/name` used for bare PR numbers |
| `theme` | `"system"` | `system`, `light`, or `dark` (also set from the top bar) |
| `poll_interval_seconds` | `90` | Seconds between polls of each PR in an active section (minimum 15) |
| `personal_code_paths` | `[]` | Paths you own or care about; given to the triage prompt |
| `reviewer_login` | `""` | Login whose review threads are counted; empty uses the `gh` account |
| `prefers_reduced_motion` | unset | `true` turns animations off; `false` keeps them even if your OS asks to reduce motion; unset follows the OS |
| `[window] list_width` | `288` | Queue column width in pixels (minimum 220; drawn at most 40% of the window) |
| `[window] width`, `height` | unset | Normal window size in pixels (minimum 900 x 600), saved when you resize |
| `[window] x`, `y` | unset | Normal window screen position in pixels, saved when you move the window |
| `[window] maximized` | `false` | Whether the window was last left maximized |
| `[agent] kind` | `"codex"` | `codex` or `fake` |
| `[agent] model` | `""` | Codex model override (empty uses your Codex default) |
| `[agent] reasoning_effort` | `""` | Codex reasoning effort override |
| `[agent] working_directory` | `""` | Local checkout for the agent; enables the "reimplements something existing" check |
| `[agent] sandbox_mode` | `"read-only"` | Codex sandbox: `read-only`, `workspace-write`, or `danger-full-access` |
| `[agent] network_access` | `false` | Opt-in network for agent commands such as `gh` (needs `workspace-write`) |
| `[agent] github_token` | `""` | If set, passed to Codex as `GH_TOKEN`; use a read-only fine-grained token |
| `[tools] gh_path` | `""` | Full path to `gh`, e.g. `/opt/homebrew/bin/gh`; empty finds it on your login shell's `PATH` |
| `[tools] codex_path` | `""` | Full path to `codex`; empty finds it on your login shell's `PATH` |

Set the `[tools]` paths only if ReviewBuddy cannot find `gh` or `codex`, or you want a specific one.
`~/` is expanded. Run `which gh` or `which codex` in a terminal to find the path, and restart
ReviewBuddy after changing them. An invalid path shows up in the GitHub banner (for `gh_path`) or
as a failed agent turn (for `codex_path`).

## Enabling the Codex agent

The Codex agent uses `@openai/codex-sdk` to drive the Codex CLI you have installed: `[tools]
codex_path` if set, otherwise `codex` on your login shell's `PATH`. It uses your normal Codex home
(`~/.codex`), so it shares your login, config, skills, and plugins. Its threads are saved in
`~/.codex/sessions`. To enable it:

1. Install the Codex CLI (`npm install -g @openai/codex` or `brew install codex`) and keep it up
   to date; check it with `codex --version`.
2. Run `codex login` once (check with `codex login status`).
3. Keep `[agent] kind = "codex"` (the default).
4. Optionally set `working_directory` to a dedicated checkout of the repo you review.

If ReviewBuddy cannot find `codex`, each agent turn fails with a note in the conversation saying
so; install it or set `[tools] codex_path` (find it with `which codex`) and restart ReviewBuddy.

**Prompt-injection risk:** the agent reads PR descriptions, comments, and patches written by other
people, and text in them can try to instruct it. Turns run without approval prompts, so the sandbox
is the safety boundary. By default the agent is `read-only` with network off. ReviewBuddy fetches
patches with `gh` itself and puts them in the prompt, so this costs little. A prompt-injected diff
therefore cannot make the agent run your authenticated `gh` to post to GitHub.

To let the agent query GitHub itself, opt in with `sandbox_mode = "workspace-write"` and
`network_access = true`. Also set `github_token` to a **read-only fine-grained token**, so the
agent's `gh` calls use that token instead of your own login. Point `working_directory` at a
dedicated checkout used only by ReviewBuddy, not your everyday working tree.

The SDK is loaded the first time the agent runs. Without Codex credentials the app still works;
each failed turn shows up as a warning in that PR's conversation. Set `kind = "fake"` to use
canned replies.

The agent's prompts are the bundled skill files in [`src/main/skills/`](src/main/skills/): first
look, follow-up, triage depth, quick vs deep, increment report, pre-screen, feedback addressed, and
the output contract. Agents return structured `reviewbuddy-classification` and
`reviewbuddy-config-proposal` fenced JSON blocks. ReviewBuddy applies them (moves the PR, records a
reclassification note, queues proposals) and renders them as inline cards.

## Fonts

- **Monospace: Cousine** (Regular, Bold, Italic, BoldItalic), bundled in
  `src/renderer/src/assets/fonts/`. The installed copies (v1.241) carry the SIL Open Font License
  1.1, not Apache 2.0. The license text is in `OFL-Cousine.txt`.
- **Body: Hanken Grotesk** (variable, SIL OFL 1.1, from `@fontsource-variable/hanken-grotesk`).
  The fallback is the system sans.

Finding: Claude Desktop's UI font is **Anthropic Sans**. Its CSS sets `--font-ui` to
`var(--font-anthropic-sans)`, which resolves to `"anthropic-sans", …, system-ui, "Segoe UI",
Roboto, Helvetica, Arial, sans-serif`. The font ships inside the app
(`Claude.app/Contents/Resources/fonts/AnthropicSans-*-Variable.ttf`) and is not installed
system-wide. It is a proprietary Anthropic typeface, so ReviewBuddy neither bundles nor references
it. We compared it against Google Fonts candidates (Inter, DM Sans, Geist, Schibsted Grotesk,
Hanken Grotesk, and others). Hanken Grotesk was the closest match in letterforms (single-story
`g`, `Q`, `t`, and `y`) and overall texture.

## Decisions on open questions

- **Codex memory folder**: the SDK uses the regular Codex home (`~/.codex`), so memories, skills,
  and sessions are shared with the Codex CLI. ReviewBuddy stores no agent memories of its own in v1.
- **Config-editing tool**: the Codex SDK has no in-process custom-tool API; only MCP is available,
  through Codex config. The agent therefore proposes changes with a fenced
  `reviewbuddy-config-proposal` block. Proposals are limited to `personal_code_paths`,
  `default_repo`, and `poll_interval_seconds`, and wait in the approval queue.
- **Front-end closer-look criteria**: an editable paragraph in `src/main/skills/triage-depth.md`.
- **Turn ordering**: after a turn ends, a pending first look runs first. Queued user messages run
  next, combined into one turn. Pending GitHub activity runs last, as one follow-up.
