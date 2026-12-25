# Agent platforms: Codex or Claude

Status: proposed, Dec 25, 2026

## Goal

ReviewBuddy's review loop should not know which agent it drives. The user picks one platform, Codex
or Claude, and ReviewBuddy runs that vendor's own unmodified CLI from the user's machine through the
vendor's SDK. Only one platform is active at a time, and switching needs a restart.

This plan also adds `-X:key=value`, which overrides config for one run.

Out of scope: running both platforms at once, moving a conversation's native history between them,
and bundling either CLI.

## Where things stand

`ReviewAgent` in `src/main/agents/agent.ts` is already a usable seam: `ReviewService` calls it and
`FakeAgent` implements it. Codex leaks past it in these places:

| Leak | Where |
| --- | --- |
| Agent construction, tool path lookup, logging | `serviceHost.ts`, `toolPaths.ts` |
| Thread tables, columns and methods | `codex_threads`, `codex_archive_pending`, `codex_delete_pending`, `Store.*Codex*` |
| Archive and delete syncing | `ReviewService.syncCodexArchive`, `drainCodexDeletions` |
| User-visible text | "Codex · Subagent", "Run codex unarchive", errors in `agent.ts` |
| Tool specs in Codex's shape (`type: "function"`) | `reviewTools.ts` |
| `/skill` rewritten to `$skill` | `resolveChatSkills` in `skillFiles.ts` |
| Skill locations | `personalSkillRoots`, `runtime/.agents/skills` |
| History replay for a new thread | `withHistory` in `codexAgent.ts`, though any platform needs it |
| Settings, approval dialog, types | `ConfigDialog.tsx`, `index.ts`, `agentKind` |

`codexAppServer.ts` and `codexPermissions.ts` are properly Codex-only and stay as they are.

## Config

```toml
agent_platform = "codex"     # or "claude"; restart to apply

[agent]                      # applies to whichever platform is active
auto_approve = false
max_tool_calls = ""
sandbox_mode = "read-only"
network_access = false
github_token = ""
# ...permission timeout, reviewer limits and patch limits, unchanged

[codex]
path = ""                    # was [tools] codex_path
model = ""                   # was the top-level model
reasoning = ""               # was the top-level reasoning

[claude]
path = ""
model = ""
reasoning = ""               # low, medium, high, xhigh or max
use_api_key = false          # see "Authentication"

[tools]
gh_path = ""
```

- **Model and reasoning belong to the platform.** A Codex model name means nothing to Claude, so a
  shared setting would break on every switch.
- **Review agents have the same problem.** Their `model` and `reasoning` move into optional `codex`
  and `claude` subtables. A blank value inherits from the active platform's section.
- **Old files keep working.** `parseConfig` reads the old keys as Codex settings when the new ones
  are absent, and the next save writes the new layout. This is the existing pattern for
  `[agent] model`.
- **`[agent] kind` goes away.** `"fake"` becomes a hand-edited `agent_platform = "fake"`. The
  dropdown offers only Codex and Claude.
- **A misspelled platform is a config error.** It must not fall back to Codex, which would send code
  to a provider the user did not choose. Agent turns stay off until it is fixed.

In Settings, a **Platform** dropdown heads the Agent section, followed by separate **Codex** and
**Claude** sections. Both can be edited at any time. A note says which platform is running when it
differs from the saved one. `executionSettings` gains the platform, both paths and `use_api_key`, so
changing them goes through the existing approval dialog.

**Trap:** saving settings updates `ReviewService.config` at once, but the agent changes only on
restart. The service must therefore take the platform from the running agent, not from the config.
Otherwise a Claude model name reaches Codex between the save and the restart.

## Config overrides with -X

```sh
review-buddy start -X:agent_platform=claude -X:claude.model=opus
review-buddy -X:agent.sandbox_mode=workspace-write -X:poll_interval_seconds=30
```

- **Keys** are dotted TOML paths, as in the config file. The value is everything after the first `=`,
  read as TOML and otherwise taken as plain text, so `claude`, `true`, `30` and `["src/"]` all work.
  A repeated key takes its last value.
- **Mistakes fail.** An unknown key or invalid value exits with code 2 before anything starts.
  `parseConfig` quietly replaces bad values with defaults, so overrides need their own strict check.
- **`agent.github_token` is refused.** Command lines are visible to other users and saved in shell
  history.
- **Overrides are never written to the file.** `ConfigFile.read()` and `update()` keep handling only
  what is on disk. A new `effective(config)` lays the overrides on top, and `ReviewService.config`
  always holds its result. Two places need care:
  - `updateConfig` assigns the saved file config to `this.config`, which would drop the overrides on
    the first settings change, or even on a window resize.
  - `deleteOldConversations` rereads the file. It must honor `-X:delete_after_days=0`, since getting
    that wrong deletes data.
- **Settings shows overridden fields as locked**, with "Set by -X for this run". The Auto toggle still
  works, since it already has its own live state.
- **They last for one process.** An app that takes over from a daemon does not inherit them. If
  ReviewBuddy is already running, `-X` is an error, because it would otherwise be ignored.

### Launching

**Today `review-buddy` with no arguments prints help and does not open the app.** Only
`review-buddy-dev` and `review-buddy-prod` do. This plan changes it to open the app, with help still
at `--help`. When ReviewBuddy is already running it says so and exits.

| Entry point | Change |
| --- | --- |
| `review-buddy [-X...]` | Start the app detached. Packaged: `Contents/MacOS/ReviewBuddy`. Source checkout: Electron on the built output. Remove `ELECTRON_RUN_AS_NODE` from its environment first |
| `review-buddy start [-X...]` | Append the overrides to `daemonCommand`; `daemon.ts` parses them |
| `review-buddy-dev` and `-prod` | Pass a leading `-X:` through after `--`, so `electron-vite` does not read it |
| Other commands | Reject `-X`; a running service would not see it |

Overrides are taken out of the arguments before `parseArgs`, which would read `-X:foo` as a group of
short flags. One parser in `src/shared/` serves the CLI, daemon and app.

## The facade

Keep `ReviewAgent` and make it neutral instead of adding another layer over it.

```
ReviewService ── ReviewAgent ─┬─ CodexAgent ── Codex SDK / App Server ── user's codex
                              ├─ ClaudeAgent ─ Claude Agent SDK ──────── user's claude
                              └─ FakeAgent
```

- Add `platform: "codex" | "claude" | "fake"`. Messages use `name`, never a literal "Codex".
- Move `platforms.ts` in front of construction: a small table giving each platform's label, path
  lookup, install and sign-in help, skill folders and agent factory. `serviceHost.ts`, `mcpSetup.ts`
  and the settings dialog read it.
- Give errors neutral text, and let the adapter supply its own recovery hint, such as the
  `codex unarchive` command.
- Make tool specs plain `{ name, description, inputSchema }`. The Codex adapter adds `type`.
- Pass selected skills as data. Each adapter writes its own mention syntax.
- Move `withHistory` out of the Codex adapter, since both need it.
- Leave recovery from uncertain turns inside the Codex adapter. It exists because App Server outlives
  a turn; Claude runs one process per turn.

`FakeAgent` and the existing `ReviewService` tests should pass with only renames. That is the check
that this step changes no behavior.

## Database

One migration, following `.claude/skills/database-rules/SKILL.md`:

- Rename `codex_threads`, `codex_archive_pending` and `codex_delete_pending` to `agent_*`, along with
  `agent_codex_thread_id`, `reviewers.codex_thread_id` and `in_codex`.
- Add `platform` to the thread and pending-delete tables. Existing rows are `codex`.

`getAgentThreadId` returns a thread only when its platform matches the running one. That handles
switching without extra state:

- **Codex to Claude:** no matching thread, so the next turn starts a new one from the stored history.
  First looks and follow-ups already resend the whole PR when there is no thread.
- **Back to Codex, with Claude turns in between:** the conversation now points at the Claude thread,
  so Codex starts fresh and does not resume a thread that missed those turns.
- **Back with nothing in between:** the original Codex thread is still current and resumes.

Archive and delete queries also filter by platform. Work for the inactive platform stays queued until
the user switches back. "Delete old conversations" should say that it is waiting, not that it failed.

## The Claude adapter

`ClaudeAgent` calls the SDK's `query()` once per turn with `pathToClaudeCodeExecutable` set to the
user's `claude`, resolved from `[claude] path` and then the login-shell `PATH`.

| Need | Codex | Claude |
| --- | --- | --- |
| Continue a conversation | `thread/resume` | `resume`; new sessions get a `sessionId` we choose, so it is saved before the turn |
| Missing conversation | Error text match | "No conversation found with session ID" becomes `ReviewThreadResumeError("missing")` |
| Archive, restore, delete | App Server calls | `archiveSession`, `unarchiveSession`, `deleteSession`; "not found" counts as deleted |
| ReviewBuddy tools | Dynamic tools | In-process MCP server using our JSON Schemas unchanged |
| Reviewer selection | `outputSchema` | `outputFormat`; return `structured_output` as text |
| Reasoning summaries | `reasoning` items | `thinking` with `display: "summarized"` |
| Tool activity | Item events | `tool_use` and `tool_result` blocks |
| Tool limit | Count and interrupt | Count in the hook, then deny and abort. Zero means `tools: []` and no saved session |
| No native subagents | Feature flags | Leave the Agent tool out of `tools` |
| Never write memories | Config flag | `autoMemoryEnabled: false` |
| Chat titles | Small model, ephemeral | `haiku` alias, no tools, `persistSession: false` |

### Permissions

This is the riskiest part, because the two CLIs enforce limits differently. Codex puts every file
access inside its OS sandbox. Claude's sandbox covers only shell commands; its file tools follow
permission rules.

**A `PreToolUse` hook decides every call.** `canUseTool` alone is not enough. In testing, an allow rule
in the user's own Claude settings let a read outside the checkout through without calling it. The hook
runs first and cannot be skipped that way.

- Reads inside the runtime, checkout, patch directories and enabled skill folders are allowed, after
  resolving symlinks.
- Other reads return `ask`, which reaches `canUseTool` and ReviewBuddy's existing approval card.
- ReviewBuddy's own tools are allowed; they do their own authorization.
- Everything else is denied. The hook sets `onFailure: "block"`, so a crash denies too.
- Its timeout must be longer than `permission_panel_timeout`.

| `sandbox_mode` | Claude |
| --- | --- |
| `read-only` | Read, Grep, Glob and Skill. **No shell** |
| `workspace-write` | Adds Edit, Write and a sandboxed shell. Writes stay in the runtime directory. Home is unreadable apart from allowed paths. Network follows `network_access` |
| `danger-full-access` | `bypassPermissions`, no sandbox |

Leaving the shell out of `read-only` differs from Codex, where the agent can run commands such as
`git log`. It means the default mode does not depend on Claude's shell sandbox, whose own
documentation says it is not a security boundary. When a sandbox is needed but unavailable, the turn
fails and never runs unsandboxed.

**Never pass the checkout as `additionalDirectories`.** In testing that loaded skills from the
checkout's `.claude/skills`, so a PR branch could add instructions to its own review. The hook grants
the reads instead.

### Settings and skills

- Load the user's and the runtime's settings (`settingSources: ["user", "project"]`), so personal
  skills, plugins and `CLAUDE.md` apply as they do with Codex. The user's hooks also run.
- Set `strictMcpConfig`. It keeps ReviewBuddy's own MCP server, and the user's other servers, out of
  reviews.
- Claude does not read `.agents/skills`. `prepareServiceFiles` links `.claude/skills` to it in the
  runtime directory. This worked in testing. Personal skills come from `~/.claude/skills`, so the
  skill list changes with the platform.
- In a source checkout, run Claude from the copied runtime in the data directory. From
  `<repo>/runtime` it would also pick up this repo's own `CLAUDE.md` and skills.

### Authentication

ReviewBuddy never handles Claude credentials. The CLI uses the login the user already has.

`ANTHROPIC_API_KEY` outranks that login, so a key left in the shell would quietly bill per token.
Unless `use_api_key` is on, the adapter removes `ANTHROPIC_API_KEY` and `ANTHROPIC_AUTH_TOKEN` from
the CLI's environment. It also logs the `apiKeySource` each session reports.

**Check before advertising this to others.** Anthropic's terms do not let third-party products offer
Claude.ai login without approval, though they allow a user to sign in to the unmodified CLI. Running
your own copy on your own plan looks fine. For distribution, ask Anthropic or document API keys as the
supported route.

### Versions and packaging

- The SDK and CLI release together (SDK 0.3.358 pairs with CLI 2.1.358), but users update the CLI on
  their own. Check `claude --version` before the first turn and require at least 2.1.327, which can
  take settings over stdin and keep them off the command line.
- Pin the SDK as a dependency. Skip its optional platform packages in pnpm and exclude them in
  `electron-builder.yml`, as with Codex. Testing confirmed the SDK runs an external `claude` without
  them. With none found, report how to install it.

## Delivery

Each step is one PR that leaves the app working.

1. **Config layout.** New sections and compatibility reads. Codex only, no dropdown yet.
2. **`-X` and launching.** Independent of Claude and useful at once.
3. **Facade and migration.** Neutral names and platform-tagged threads, with no behavior change.
4. **Claude adapter.** Adapter, hook, dropdown and the Claude section in Settings.
5. **Packaging and docs.** Exclusions, README, `docs/config.md` and `docs/requirements.md`, which
   currently says to call Codex "with no provider-neutral wrapper".

### Tests

- **Config:** old files load as Codex settings and survive a round trip; a bad platform is an error.
- **`-X`:** parsing, rejection, and that no save ever writes an override to disk.
- **Store:** the migration, and all three switching cases above.
- **Shared contract:** one suite run against both adapters with scripted CLIs, covering resume,
  missing threads, cancellation, tool limits, approval timeouts and structured output.
- **Claude hook:** symlink escapes, `..` paths, permissive user settings, and a hook that throws.

## What has been tested, and what has not

Checked on Linux with SDK 0.3.358 and CLI 2.1.358: running an external CLI without the bundled one,
resuming, the missing-session message, archiving and deleting, JSON Schema tools, structured output
with tools off, the skills link, and the permission behavior described above.

Check on a Mac before starting step 4:

1. The sandboxed shell: does hiding home while allowing the checkout hold, and do `git` and `gh` still
   run? The test machine had no sandbox support. If it does not hold, ship `read-only` first.
2. Do organization-managed settings that allow only managed hooks also disable ours? If so, refuse to
   run, because the hook is the read boundary.
3. Does an unanswered approval survive with `permission_panel_timeout = 0`?
4. Can a tool call run for minutes? `StartReviewer` waits for the whole specialist review.
5. Do skill mentions in the middle of a prompt work? ReviewBuddy's templates put them after the
   system prompt.

## Decisions to confirm

1. **No shell in Claude's `read-only` mode.** Recommended. The cost is no `git log` or `git blame`
   unless the user chooses `workspace-write`.
2. **The user's other MCP servers stay out of Claude reviews.** Recommended, since they can reach the
   network. Codex reviews do load them today.
3. **`review-buddy` with no arguments opens the app** instead of printing help.
