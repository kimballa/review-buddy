# ReviewBuddy

<picture>
  <source media="(prefers-reduced-motion: reduce)" srcset="assets/wordmark.png">
  <img src="assets/wordmark-animated.webp" width="360" height="80" alt="Review//Buddy">
</picture>

A curated inbox of the pull requests you review, and agentic support in focusing your review attention.

<img src="assets/demo-dark.webp" width="800" alt="ReviewBuddy in dark mode with the pull request queue and an agent review">

Requirements and scope: [docs/requirements.md](docs/requirements.md).

## Getting started

Prerequisites: Node 22.12+ (developed on Node 26), pnpm 11, the
[GitHub CLI](https://cli.github.com/) signed in (`gh auth login`, check with `gh auth status`), and
for the real agent the [Codex CLI or Claude Code](#choosing-an-agent) installed and signed in.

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

The app reads your login shell's `PATH` at startup, so `gh`, `codex`, `claude`, and other tools you
installed (for example with Homebrew or npm) are found even when you launch it from Finder or the
Dock. The app does not include an agent CLI; install one separately (see below).

## Using it

- **+** adds a PR: a number (in `default_repo`), `owner/repo#123`, or a GitHub PR URL.
- **New conversation** starts a private chat without a PR. Its title starts with the first line.
  The agent can summarize the first accepted message in the background.
- The left pane groups PRs into categories. Drag rows to reorder them or move them between any two
  sections. Closed and merged PRs move to Done automatically and stop being polled.
- The right pane is a conversation with the agent: first look, follow-ups, your questions, and an
  activity feed. The agent revisits its recommendation when new commits arrive.
- Type `/` in the composer to search skills.
- Ask ReviewBuddy in chat to launch a specialist reviewer for a focused review.
- Agents tag PRs and give you a short read on what changed and where to look.
- Use **+ TAG** (in the PR row or the conversation header) to add your own tags beside
  agent-managed tags.
- Use **Issues** to track findings from you, ReviewBuddy, and its specialist reviewers within each PR.
- [Connect Codex or Claude Code via MCP](#mcp-setup) so your coding agent can add PRs and read ReviewBuddy’s
  findings, fix them in your checkout, and answer the ones it disagrees with.
- Agents can inspect a local checkout for a deeper review when one is configured for the repository.
- The agent can query GitHub on its own (for example with `gh`) only if you opt in to `[agent]
  network_access` (see below).
- Agents sort PRs among the four active sections; only you (or a closed or merged PR) move a PR to
  Done. Agent markdown never loads images; image links show as their alt text.

## Command line

`review-buddy` works with your queue from a terminal. Run `review-buddy --help` for every command.

```sh
review-buddy pr add my-repo#123            # track a PR and start its first look
review-buddy pr status my-repo#123         # recommendation, issue counts, CI, and summary
review-buddy issue list --pr my-repo#123   # open issues on one PR
review-buddy pr list --all --json          # every tracked PR, including Done, as JSON
```

Name a PR as `owner/repo#123`, `repo#123` (owned by you), or `123` (in `default_repo`). Commands
that only read work at any time; the others need ReviewBuddy to be running, as the app or in the
background. Every command takes `--json`; when one fails, it prints `{"error": "..."}` and exits
nonzero.

### Running in the background

`review-buddy start` runs ReviewBuddy without a window. It polls GitHub, reviews PRs, and serves MCP
as the app does, using the same config and database. `review-buddy status` prints `Running` or
`Stopped`, and `review-buddy stop` stops it, or quits the app if that is what is running. Only one of
the two runs at a time: opening the app offers to stop the background one and take over.

In the background ReviewBuddy always works in Auto mode, whatever `auto_approve` says, because nobody
is there to approve requests. What Auto mode would still ask about, such as reading files outside the
sandbox or changing an issue you filed, is denied. The app keeps your own Auto setting.

Add `-X:key=value`, as often as needed, to change a setting from [config.toml](docs/config.md) for that
run only:

```sh
review-buddy start -X:codex.model=gpt-5.4 -X:agent.sandbox_mode=workspace-write
```

Restart after changing the config. The log is `daemon.log` beside the database.

### Finding the command

On macOS, the installed app links the command into `~/.local/bin` when it starts, leaving anything
else already there alone. If your shell cannot find it, add that directory to your `PATH`:

```sh
echo 'export PATH="$HOME/.local/bin:$PATH"' >> ~/.zshrc
```

From a source checkout, `bin/review-buddy-dev issue list` runs the command from the current source,
and `bin/review-buddy-prod issue list` from a fresh production build.

## Storage and configuration

ReviewBuddy follows XDG on every platform, so the app and command line share the same files:

| What | Location |
| --- | --- |
| Preferences | `$XDG_CONFIG_HOME/ReviewBuddy/config.toml` (default `~/.config/ReviewBuddy/config.toml`) |
| State (SQLite, via `node:sqlite`) | `$XDG_DATA_HOME/ReviewBuddy/state.sqlite` (default `~/.local/share/ReviewBuddy/state.sqlite`) |
| Global memories | `$XDG_CONFIG_HOME/ReviewBuddy/memories/*.md` |
| Repository memories | `.ReviewBuddy/memories/*.md` in the configured checkout |

Config keys are documented in [docs/config.md](docs/config.md).

## Choosing an agent

ReviewBuddy reviews with either Codex or Claude, using the CLI you already have installed and signed in.
Choose one under **Edit config → Agent → Platform**, or with `agent_platform`, and restart. To try the
other for one background run, use `review-buddy start -X:agent_platform=claude`.

After a switch, each conversation continues on the new agent with its saved messages. Codex and Claude have
[different sandboxes](docs/config.md#sandbox-modes).

### Claude

1. Install [Claude Code](https://code.claude.com/docs/en/setup) 2.1.327 or later; check it with
   `claude --version`.
2. Run `claude` once and sign in.
3. Set `agent_platform = "claude"`.
4. On Linux, install `bubblewrap` and `socat`, which Claude's sandbox needs.

Reviews use your Claude settings, permission rules, skills, plugins, and MCP servers.

### Codex

The Codex agent uses App Server from your installed Codex CLI. ReviewBuddy looks up
`[codex] path` first, then `codex` on your login shell's `PATH`. It uses your normal Codex home
(`~/.codex`), so it shares your login, config, skills, and plugins. Its threads are saved in
`~/.codex/sessions`. To enable it:

1. Install the Codex CLI (`npm install -g @openai/codex` or `brew install codex`) and keep it up
   to date; check it with `codex --version`.
2. Run `codex login` once (check with `codex login status`).
3. Keep `agent_platform = "codex"` (the default).
4. Optionally set `working_directory` under `[repos."owner/repo"]` to a dedicated checkout of that repo.

If ReviewBuddy cannot find `codex`, each agent turn fails with a note in the conversation saying
so; install it or set `[codex] path` (find it with `which codex`) and restart ReviewBuddy.

### Security

**Prompt-injection risk:** the agent reads PR descriptions, comments, and patches written by other
people, and text in them can try to instruct it. By default the agent can read the
configured checkout and ReviewBuddy runtime, and its commands have no network access. ReviewBuddy puts the PR patch
in the prompt. Reads and searches there run without prompting. On Codex, ReviewBuddy automatically approves
read requests for enabled personal and plugin skills and files in their canonical skill directories.
Other read requests go to you in the requesting chat, unless your
own Claude settings already allow them. Auto applies immediately to
new ReviewBuddy actions, such as filing issues and launching reviewers within the configured soft
limit. Explicit `danger-full-access` disables the sandbox.

To let the agent query GitHub itself, opt in with `sandbox_mode = "workspace-write"` and
`network_access = true`. Also set `github_token` to a **read-only fine-grained token**, so the
agent's `gh` calls use that token instead of your own login. Point `working_directory` at a
dedicated checkout used only by ReviewBuddy, not your everyday working tree.

For Codex, ReviewBuddy starts App Server on the first turn. Development installs can use the npm Codex CLI
when Codex is absent from PATH. Failed turns show a warning in the PR conversation.
Set `agent_platform = "fake"` to use canned replies.

## MCP setup

Open ReviewBuddy once, then run the command for your client and start a new session.
Or ask ReviewBuddy to `/setup-mcp` for Codex or Claude Code. Try “Add my-gh-username/my-repo#123
to ReviewBuddy.” The `add_pr` tool requires ReviewBuddy to be running (the app or
`review-buddy start`) and starts the usual first look for a new PR. Calling it again returns the
existing PR. Agents can read saved issues, analysis, and specialist reports for tracked PRs even when
ReviewBuddy is not running. `latest_analysis` also says whether a review is in progress or failed.

With `respond_to_issue`, your coding agent can dispute an issue or explain a pushed fix while the
app is running. ReviewBuddy treats the message as untrusted content, answers in the PR's main
conversation, and returns its reply with the updated issue. It can correct or resolve its own
issues, but only you can close the ones you filed. If a reply takes longer than 45 seconds, the
agent collects it with `issue_response`. ReviewBuddy answers two responses per issue.

### Run from the repo

```sh
pnpm install && pnpm build
db="${XDG_DATA_HOME:-$HOME/.local/share}/ReviewBuddy/state.sqlite"
codex mcp add reviewbuddy -- node "$PWD/out/main/mcp/mcp.js" --database "$db"
claude mcp remove --scope user reviewbuddy || true
claude mcp add --scope user reviewbuddy -- node "$PWD/out/main/mcp/mcp.js" --database "$db"
```

### Setup for installed app users

```sh
app=/Applications/ReviewBuddy.app/Contents
db="${XDG_DATA_HOME:-$HOME/.local/share}/ReviewBuddy/state.sqlite"
codex mcp add reviewbuddy -- /usr/bin/env ELECTRON_RUN_AS_NODE=1 "$app/MacOS/ReviewBuddy" "$app/Resources/app.asar/out/main/mcp/mcp.js" --database "$db"
claude mcp remove --scope user reviewbuddy || true
claude mcp add --scope user reviewbuddy -- /usr/bin/env ELECTRON_RUN_AS_NODE=1 "$app/MacOS/ReviewBuddy" "$app/Resources/app.asar/out/main/mcp/mcp.js" --database "$db"
```

## Customizing reviews

Tell ReviewBuddy in chat how you want it to review, such as “stop suggesting tests for retry
timing.” It proposes a **memory**, and you choose in **Proposals** whether to save it globally or
for that repository. See [Memories](docs/config.md#memories).

Press **⌘O** to track a pull request, **⌘T** to start a conversation, and **⌘J** / **⌘K** to go to the next or previous PR (**Ctrl** on
Windows and Linux). **Settings → Hotkeys** lists the shortcuts.

Filter by **mine** to see PRs you authored. Open **Settings → Prompts directory** to edit prompts.
ReviewBuddy restores missing files on startup and keeps your changes. The agent also
uses your personal skills.

Use **Settings → Review agents** to add specialist reviewers. After the first look, ReviewBuddy
chooses reviewers by trigger and incorporates their findings. You can also ask for a specialist in
chat, including a one-off review without configuring it first.

Under **Edit config → Agent**, set the limits for specialist launches managed by ReviewBuddy. The soft limit (default 3)
controls automatic first-look launches and how many chat launches Auto permits before asking.
The hard limit (default 8) rejects additional launches. Before starting reviews, ReviewBuddy makes
sure the agent's own subagent tools are disabled so specialists go through these controls.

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
