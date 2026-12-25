# Agent platforms: Codex or Claude

Status: proposed, Dec 25, 2026

## Goal

ReviewBuddy's review loop should not know which agent it drives. The user picks one platform, Codex
or Claude, and ReviewBuddy runs that vendor's own unmodified CLI from the user's machine through the
vendor's SDK. Only one platform runs reviews at a time, and switching needs a restart.

This plan also adds `-X:key=value` to `review-buddy start`, which overrides config for one background
run.

Out of scope: reviewing with both platforms at once, converting native threads from one to the other,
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
differs from the saved one. `executionSettings` gains the platform and both paths, so
changing them goes through the existing approval dialog.

**Trap:** saving settings updates `ReviewService.config` at once, but the agent changes only on
restart. The service must therefore take the platform from the running agent, not from the config.
Otherwise a Claude model name reaches Codex between the save and the restart.

## Config overrides with -X

```sh
review-buddy start -X:agent_platform=claude -X:claude.model=opus
review-buddy start -X:agent.sandbox_mode=workspace-write -X:poll_interval_seconds=30
```

Only `start` takes `-X`. The app reads its config from the file as before, and `review-buddy` with no
arguments still prints help. Repeat `-X` as often as needed.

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
    any save.
  - `deleteOldConversations` rereads the file. It must honor `-X:delete_after_days=0`, since getting
    that wrong deletes data.
- **They last for one process.** An app that takes over from a daemon does not inherit them. If
  ReviewBuddy is already running, `-X` is an error, because it would otherwise be ignored.

`start` appends the overrides to `daemonCommand`, and `daemon.ts` parses and applies them. Every other
command rejects `-X`, since a running service would not see it. Overrides are taken out of the
arguments before `parseArgs`, which would read `-X:foo` as a group of short flags. The CLI and daemon
share one parser.

## The facade

Keep `ReviewAgent` and make it neutral instead of adding another layer over it.

```
ReviewService ── ReviewAgent ─┬─ CodexAgent ── Codex SDK / App Server ── user's codex
                              ├─ ClaudeAgent ─ Claude Agent SDK ──────── user's claude
                              └─ FakeAgent
```

- Add `platform: "codex" | "claude" | "fake"`. Messages use `name`, never a literal "Codex".
- Add `platforms.ts`, a small table giving each platform's label, path
  lookup, install help, skill folders and agent factory. `serviceHost.ts`, `mcpSetup.ts`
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
- Add `superseded_at` to the thread table, and `history_after_message_id` (a reference to `messages`)
  to `conversations`. The next section explains both.

## Switching platforms

### Can a conversation move to the other platform?

**The native thread cannot, but the conversation carries on.** ReviewBuddy keeps its own copy of the
messages, issues and reports, so nothing disappears from the app.

`getAgentThreadId` returns a thread only when its platform matches the running one. After a switch:

1. Nothing happens to a PR until its next turn. There is no bulk conversion and no burst of usage.
2. That turn finds no matching thread and starts a new one on the new platform. It receives the saved
   user and agent messages and the whole PR. The code already does this whenever a thread is missing.
3. The chat shows "Continued on Claude with the saved conversation."

The new agent does not get the old one's tool output, reasoning or cached file reads. It may reread
code, and the first turn on each PR costs more.

Switching back works the same way. If a PR had no turns in between, its original thread is still
current and resumes. Otherwise it starts another new thread, because the old one missed those turns.

### Resetting a PR

**Reset conversation** in the PR menu starts over, on either platform, whether or not you switched. It
is for when the saved history itself is unhelpful. After a confirmation it:

1. Supersedes every agent thread the PR has.
2. Sets `history_after_message_id` to the newest message. Earlier messages stay visible above a
   "Conversation reset" divider, but are never sent to an agent again. That includes the old
   specialist reports, which `runAgent` adds separately.
3. Clears `lastReviewedSha` and any paused, queued or retry state, then runs a new first look.

Issues, tags, section and memories stay. The agent can still read issues through `ListIssues`, so it
does not file them again. Reset is unavailable while a turn is running; stop the turn first. Standalone
chats do not need it, since a new chat does the same.

### What happens to threads on the old platform?

**One rule: when a conversation stops using a thread, ReviewBuddy archives it, then deletes it along
with the conversation.** This is what Done PRs get today, applied sooner.

| Event | Old threads |
| --- | --- |
| First successful turn on the new platform | All of that conversation's old-platform threads, specialists included, are superseded and archived |
| Reset | All of the PR's threads are superseded and archived |
| PR moved to Done | Archived, whichever platform they are on |
| `delete_after_days` passes | Deleted, whichever platform they are on |
| Switched, but the PR has had no turn since | Kept, since switching back would resume them |

Archiving waits for the first *successful* turn, so a new platform that does not work yet cannot retire
working threads. Superseded threads stay archived when a PR comes back from Done. Deletion is not
immediate because `-X:agent_platform=claude` may be a one-day trial.

**Cleanup reaches the inactive platform.** Only the active platform runs turns, but archive and delete
requests go to whichever platform owns the thread. ReviewBuddy opens that adapter only when it has
such work and closes it afterwards. It never sends a prompt through it. For Claude this only touches
local files. For Codex it briefly starts App Server.

### Specialist reviewers

Specialists follow the same rules as the main conversation, with less to move. Each run already starts
a new thread with the whole PR and its own instruction, and never resumes an earlier one.

- **Switching:** the next specialist run simply uses the new platform and that platform's `model` and
  `reasoning` for the reviewer. Reports already written are given to the new main agent.
- **Interrupted by the restart:** finished reports are kept. Specialists that had not started run on the
  new platform. One stopped partway is marked interrupted and can be requested again, as today.
- **Reset:** specialist threads are superseded with the main one. Pending reviewer requests, saved triage
  and selection retries are cleared. Old reports stay visible but are not sent to any agent. The new
  first look selects specialists again. Reset is unavailable while a specialist is running.
- **Cleanup:** every specialist thread is recorded against its PR, so the table above covers it, as well
  as any native Codex subagent threads from older versions. With no switch or reset, specialist threads
  are archived when the PR is Done, as today.

### When the old CLI is gone

If the old CLI has been uninstalled, the work stays queued and is retried at each start. "Delete old
conversations" reports how many threads are waiting and for which platform. With
`delete_after_days = 0`, archived threads are kept forever, as they are now.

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
- The user's MCP tools follow the user's own Claude permission rules. One that would prompt is denied,
  as with Codex, because ReviewBuddy does not answer such prompts.
- Shell commands are allowed when they run in the sandbox.
- Everything else is denied. The hook sets `onFailure: "block"`, so a crash denies too.
- Its timeout must be longer than `permission_panel_timeout`.

| `sandbox_mode` | Claude |
| --- | --- |
| `read-only` | Read, Grep, Glob, Skill and a sandboxed shell with no writes and no network. Home is unreadable apart from allowed paths |
| `workspace-write` | Adds Edit and Write. Writes, from the shell too, stay in the runtime directory; the checkout stays readable only. Network follows `network_access` |
| `danger-full-access` | `bypassPermissions`, no sandbox |

These modes mean the same as they do for Codex today, where `workspace-write` also covers only the
runtime directory and only `danger-full-access` can change the checkout.

The shell runs in Claude's own sandbox, set up to match the Codex profiles:

- `denyRead` covers home. `allowRead` reopens the runtime, checkout, patch directories and the tools the
  shell needs.
- Claude's sandbox lets commands write to the working directory by default, so `read-only` adds the
  runtime to `denyWrite`.
- `allowUnsandboxedCommands` is off, and the hook denies any command that asks to run outside the
  sandbox.
- When the sandbox is unavailable, the turn fails with instructions. It never runs unsandboxed. On Linux
  this means installing `bubblewrap` and `socat`.

Claude's documentation says this sandbox is not a security boundary, so matching settings do not
guarantee equal strength.

**Pass the checkout as `additionalDirectories`.** The user names this directory explicitly and wants
its skills, so reviews load the checkout's `.claude/skills`. Those skills come from whatever is checked
out there, and the user accepts that risk. `docs/config.md` should say so beside `working_directory`.

The SDK also treats an added directory as a place the agent may edit. In `read-only`
and `workspace-write`, ReviewBuddy prevents that, as with Codex: the hook denies edits there and the
shell sandbox gets it in `denyWrite`. A skill cannot loosen this, because its tool calls go through the
same hook.

### Settings and skills

- Load the user's and the runtime's settings (`settingSources: ["user", "project"]`), so personal
  skills, plugins and `CLAUDE.md` apply as they do with Codex. The user's hooks also run.
- Load the user's MCP servers, as Codex reviews do, but not ReviewBuddy's own external one. Name the
  in-process server `reviewbuddy_internal` and put `reviewbuddy` in `deniedMcpServers`. In testing, two
  servers named `reviewbuddy` had their tools merged, while this setup kept only the internal one.
- Load ReviewBuddy's own skills as a local plugin named `reviewbuddy`. A `.claude-plugin/plugin.json` in
  the runtime directory points at the existing `.agents/skills`, so nothing is copied or linked.
- **ReviewBuddy's skills take priority over personal and checkout skills of the same name.** As a plugin
  they are called `reviewbuddy:first-look` and so on, so they cannot be shadowed. In testing, plain
  `/first-look` ran the user's personal skill instead, while `/reviewbuddy:first-look` always ran ours,
  including in the middle of a prompt.
- Prompt files keep saying `/first-look`. The Claude adapter supplies the full name when a template or
  chat message names a built-in skill, before PR text is filled in. The Codex adapter gets the same
  priority by passing the built-in skill's path explicitly.
- Personal skills come from `~/.claude/skills`, so that part of the skill list changes with the platform.
- Checkout skills make the skill list depend on the PR's repository. `ReviewService.skills()`, the
  `listSkills` and `openSkill` IPC calls and the composer's skill picker need the PR key. Today they use
  one list for the whole app.
- In a source checkout, run Claude from the copied runtime in the data directory. From
  `<repo>/runtime` it would also pick up this repo's own `CLAUDE.md` and skills.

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
2. **`-X` for `review-buddy start`.** Independent of Claude and useful at once.
3. **Facade and migration.** Neutral names and platform-tagged threads, with no behavior change.
4. **Reset and supersede.** The reset action, and archiving of superseded threads. Useful with Codex
   alone.
5. **Claude adapter.** Adapter, hook, dropdown, the Claude section in Settings, and cleanup on the
   inactive platform.
6. **Packaging and docs.** Exclusions, README, `docs/config.md` and `docs/requirements.md`, which
   currently says to call Codex "with no provider-neutral wrapper".

### Tests

- **Config:** old files load as Codex settings and survive a round trip; a bad platform is an error.
- **`-X`:** parsing, rejection by other commands, and that no save ever writes an override to disk.
- **Switching:** the migration; moving, moving back with and without turns in between; a failed first
  turn that must not archive anything; cleanup with the old CLI missing.
- **Reset:** no earlier message or report reaches a prompt, and issues survive.
- **Specialists:** all of a PR's specialist threads are archived and deleted with the main one, after a
  switch and after a reset; a pending specialist runs on the new platform with that platform's model.
- **Shared contract:** one suite run against both adapters with scripted CLIs, covering resume,
  missing threads, cancellation, tool limits, approval timeouts and structured output.
- **Claude hook:** symlink escapes, `..` paths, permissive user settings, and a hook that throws.

## What has been tested, and what has not

Checked on Linux with SDK 0.3.358 and CLI 2.1.358: running an external CLI without the bundled one,
resuming, the missing-session message, archiving and deleting, JSON Schema tools, structured output
with tools off, the skills plugin and its priority, MCP server filtering, and the permission behavior described above.

The shell sandbox was not tested, because the test machine does not support it. That does not hold up
shipping.

Check while building step 5:

1. Do organization-managed settings that allow only managed hooks also disable ours? If so, refuse to
   run, because the hook is the read boundary.
2. Does an unanswered approval survive with `permission_panel_timeout = 0`?
3. Can a tool call run for minutes? `StartReviewer` waits for the whole specialist review.

## Decisions

Settled with the maintainer:

1. Each `sandbox_mode` means the same on both platforms, including a sandboxed shell in `read-only`.
2. The user's MCP servers load in Claude reviews, as they do in Codex reviews.
3. `-X` works only with `review-buddy start`, and `review-buddy` alone still prints help.
4. Resetting a PR runs a new first look right away.
5. Skills in the configured checkout load, and the user accepts the risk. ReviewBuddy's own skills win any
   name clash.
