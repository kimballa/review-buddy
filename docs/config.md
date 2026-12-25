# ReviewBuddy configuration

Preferences live in `$XDG_CONFIG_HOME/ReviewBuddy/config.toml` (default
`~/.config/ReviewBuddy/config.toml`), created with comments on first launch.
Use **Settings → Edit config** to change preferences in the app, or edit the file directly and
restart ReviewBuddy. The app saves each field as you leave it, and saving regenerates the TOML comments.

| Key | Default | Meaning |
| --- | --- | --- |
| `agent_platform` | `"codex"` | Program that reviews PRs: `codex`, `claude`, or `fake` (canned replies). Any other value keeps the agent off |
| `github_adapter` | `"gh"` | How GitHub is reached: `gh`, or `claude-cloud` in a Claude Code cloud session, whose proxy refuses GraphQL |
| `default_repo` | `""` | `owner/name` used for bare PR numbers |
| `theme` | `"system"` | `system`, `light`, or `dark` (also set from the top bar) |
| `cursor` | `"bar"` | Chat composer cursor shape (`bar`, `block`, or `underscore`) |
| `show_done` | `true` | Show the Done section in the review queue (also set from the top bar) |
| `poll_interval_seconds` | `90` | Seconds between polls of each PR in an active section (15 to 86,400 seconds, up to 24 hours) |
| `reviewer_login` | `""` | Login whose review threads are counted; empty uses the `gh` account |
| `prefers_reduced_motion` | unset | `true` turns animations off; `false` keeps them even if your OS asks to reduce motion; unset follows the OS |
| `delete_after_days` | `30` | Days before the local data and agent threads of a Done or untracked PR, or an archived conversation, are permanently deleted. `0` keeps them |
| `[window] list_width` | `288` | Queue column width in pixels (minimum 220; drawn at most 40% of the window) |
| `[window] width`, `height` | unset | Normal window size in pixels (minimum 900 x 600), saved when you resize |
| `[window] x`, `y` | unset | Normal window screen position in pixels, saved when you move the window |
| `[window] maximized` | `false` | Whether the window was last left maximized |
| `[codex] path` | `""` | Full path to `codex`; empty finds it on your login shell's `PATH` |
| `[codex] model` | `""` | Main model: a full ID, or `astra`, `sol`, `terra`, or `luna` for the newest one Codex lists (blank uses your Codex default) |
| `[codex] reasoning` | `""` | Main reasoning effort (blank uses your Codex default) |
| `[claude] path` | `""` | Full path to `claude`; empty finds it on your login shell's `PATH` |
| `[claude] model` | `""` | Main model: a full ID, or `fable`, `opus`, `sonnet`, or `haiku` for the newest one your Claude Code knows (blank uses your Claude default) |
| `[claude] reasoning` | `""` | Main reasoning effort: `low`, `medium`, `high`, `xhigh`, or `max` (blank uses your Claude default) |
| `[agent] permission_panel_timeout` | `120` | Seconds before an unanswered permission panel expires and the request is denied. Set to `0` to wait indefinitely. |
| `[agent] max_patch_preview_bytes` | `120000` | Maximum UTF-8 bytes of patch text in a prompt |
| `[agent] max_patch_preview_lines` | `3000` | Maximum lines of patch text in a prompt |
| `[agent] max_patch_api_calls` | `100` | Maximum GitHub requests to reconstruct an unavailable patch, including file-list pages and individual file reads |
| `[agent] max_tool_calls` | `""` | Best-effort agent tool call limit per turn. Empty leaves the turn uncapped. Zero disables tools, and puts the skills a prompt names into the prompt |
| `[agent] patch_temp_directory` | `""` | Absolute parent directory for full patch files. Empty uses the OS temp directory |
| `[agent] sandbox_mode` | `"read-only"` | `read-only`, `workspace-write`, or `danger-full-access`. See [Sandbox modes](#sandbox-modes) |
| `[agent] network_access` | `false` | Enables shell networking in `workspace-write` mode. The `read-only` sandbox restricts networking and `danger-full-access` leaves it unrestricted |
| `[agent] github_token` | `""` | If set, passed to the agent as `GH_TOKEN`; use a read-only fine-grained token |
| `[tools] gh_path` | `""` | Full path to `gh`, e.g. `/opt/homebrew/bin/gh`; empty finds it on your login shell's `PATH` |

Patch files stay in a private per-PR directory so a resumed agent can read them. ReviewBuddy removes
that directory when you stop tracking the PR.

Set `gh_path`, `[codex] path`, or `[claude] path` only if ReviewBuddy cannot find that program, or you want a specific one.
Use an absolute path or a path starting with `~/`. Run `which gh` (or `which codex`, `which claude`) in a terminal to
find the path. An invalid path shows up in the GitHub banner (for `gh_path`) or as a failed agent
turn (for an agent's path). Restart ReviewBuddy after changing tool paths, the agent platform, the GitHub adapter, or the
GitHub token. Model, reasoning, sandbox, and network changes made in **Edit config** apply on the next
agent turn.

## Overrides for one run

`review-buddy start -X:key=value` changes a setting while that background process runs, without
saving it. Name keys as in the table above, such as `-X:codex.model=...` or
`-X:'repos."owner/repo".working_directory=/path'`. Everything after the first `=` is the value. Repeat
`-X` for more settings. An unknown key or invalid value stops ReviewBuddy from starting.

`review-buddy start --config overrides.toml` applies every setting in a TOML file, laid out like
`config.toml`, as if each were passed with `-X`. The file need only hold what you want to change, and
an `-X` on the command line wins over it. The file is read when ReviewBuddy starts, and its values are
TOML, so text needs quotes.

```toml
agent_platform = "claude"

[claude]
model = "sonnet"
```

Review agents, `github_token` and `auto_approve` cannot be set either way, so a full copy of
`config.toml` is rejected until you delete them.

## Sandbox modes

Codex and Claude each apply `sandbox_mode` with their own security controls, so it does not mean exactly
the same on both.

| Mode | Codex | Claude |
| --- | --- | --- |
| `read-only` | Files and commands are read-only, with no network | No file editing tools. Commands run in Claude's sandbox with no network, and can write only temporary files |
| `workspace-write` | Can write in ReviewBuddy's runtime directory | Can write in ReviewBuddy's runtime directory, and can ask you to approve other edits |
| `danger-full-access` | No sandbox | No sandbox and no permission prompts |

On Claude, your own Claude Code settings also apply. Anything they allow, such as `Read(//**)`, is allowed
in reviews without asking. Approving a request covers that one call. Claude's sandbox covers only shell commands. Those cannot write to the
checkout, or read your home folder apart from the folders a review needs. On Linux it requires
`bubblewrap` and `socat`.

## Repository settings

Set paths you own or care about under the corresponding repository. ReviewBuddy uses them in that
repository's triage prompts. Approved path proposals update the repository that originated the
proposal. Set `working_directory` to a local checkout the agent can inspect when it checks for
existing implementations. The agent starts in ReviewBuddy's runtime directory and uses this path to
find the checkout. Claude also loads skills from the checkout's `.claude/skills`, so they come from whatever
branch is checked out there.

```toml
[repos."owner/repo"]
personal_code_paths = ["src/orders/"]
working_directory = "/path/to/repo"
```

Older top-level paths carry over to `default_repo` when that repository has no path list. If
`default_repo` is unset, move the old list into a repository table to use it.

## Memories

Memories are short Markdown files with lasting guidance about how to review. Every review turn
includes them, specialists too. Edit or delete the files directly, or ask ReviewBuddy in chat to
propose one. Nothing is saved until you approve it in **Proposals**.

- **Global:** `memories/` beside `config.toml`. Open it from **Settings → Memories directory**.
- **Repository:** `.ReviewBuddy/memories/` in the repository's `working_directory`. Commit these to
  share them. They take precedence over global memories.

ReviewBuddy reads up to 100,000 bytes or 500 lines per scope, whichever comes first, in file name
order. If you enabled Codex's own
memories, reviews can read them, but ReviewBuddy threads never add to them.

## Review agents

Use **Settings → Review agents** or add tables like these to the config file. Each reviewer needs
a `name`, `trigger`, and `instruction`. A repository entry replaces the global reviewer of the
same name for that repo.

```toml
[[review_agents]]
name = "Security Reviewer"
trigger = "If the change touches permissions"
instruction = "Check authorization boundaries."

[[repos."owner/repo".review_agents]]
name = "Security Reviewer"
trigger = "always"
instruction = "Use $security-review."
codex.reasoning = "high"
```

Set `codex.model` and `codex.reasoning` to override the main agent's `[codex]` settings for one
reviewer, or `claude.model` and `claude.reasoning` for `[claude]`. Each is inherited independently when omitted. Older top-level and `[agent]` model settings,
`[tools] codex_path`, and a reviewer's plain `model` and `reasoning` are still read, and move to the
new keys on save.

Set `reviewer_soft_limit` and `reviewer_hard_limit` under `[agent]`. The soft limit (default 3)
controls automatic first-look launches and how many chat launches Auto permits before asking.
The hard limit (default 8) caps ReviewBuddy-managed launches per turn. ReviewBuddy disables
the agent's own subagent tools. Use nonnegative whole numbers with the soft
limit at or below the hard limit. A hard limit of `0` disables specialist launches. Click
**Start reviewers** on the card or reply **Start reviewers** to approve additional reviewers.

The main agent sees names and triggers. Selected specialists receive their own instruction
and PR context in separate agent threads. Only the main conversation accepts your messages.
