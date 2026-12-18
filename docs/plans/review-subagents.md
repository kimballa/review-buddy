# Review Buddy: next features

Dec 18, 2026 · @Aaron Kimball

## Overview

Review Buddy v1 works and is already useful; this set of features makes the agent’s behavior visible and tailorable, and splits app-owned skills from user-owned prompts.

- A **mine** tag on PRs the user authored.
- An ellipsis button that reveals the prompt Codex was sent.
- An app-owned runtime directory holding Codex skills, used as the Codex working directory.
- A user-owned prompts directory of short, editable markdown files.
- A gear icon popup menu with edit-config and open-prompts-folder actions.
- A readme in the prompts directory explaining that the files are meant to be edited.

* User-defined review agents in `config.toml`, globally or per repo, run as subagents at the main agent’s discretion.

## Mine tag

When the PR author is the user, the existing tagging system adds a **mine** tag. Reviewing your own PRs through Review Buddy has already proven useful, as a different lens on your own work, so those PRs should be easy to spot and filter.

## Show the prompt Codex was sent

Today Codex activity shows only a one-sentence summary such as “Codex is taking the first look”, and the app gives no way to see what that means. Each such summary gets a small ellipsis button after it.

- Clicking the button expands an inset box under the summary line.
- Clicking again collapses it.
- The box shows the static prompt text that was actually sent to Codex.
- This should visually be shown as a little “panel” with a distinct background color in the chat scroll below the summary line.
- It leaves out bulk collateral: the PR body and any large attachment chunks are not shown.
- See the later section of this doc about template files with \[MACROS\] for variable content; we can actually just reproduce this doc verbatim without macro expansion in this “expand” infobox.

## App-owned runtime skills

Review Buddy defines skills that exist only in the context of its own conversations, and treats them as app source code: the app fully controls them and overwrites local edits. Codex finds them because Review Buddy runs Codex with a working directory that contains a `.agents/skills` folder. This adds skills without cutting Codex off from the user’s normal skills.

**In the source repo.** The repo’s top-level `.agents` is for developing Review Buddy itself, so the runtime skills live in a separate `runtime` directory:

```
runtime/
  .agents/
    skills/
```

The `bin/review-buddy-dev` and `bin/review-buddy-prod` scripts `cd` into `runtime` before launching, so Codex picks up the Review Buddy skills.

**In the packaged app.** This `runtime` dir tree is included in the packaged Electron app by our packaging process. On launch, the app unpacks its bundled skill files into `$XDG_DATA_HOME/``R``eview``B``uddy/runtime`, with `.agents/skills` underneath, replacing whatever is there. The packaged Electron app then switches its own working directory to that folder. Dev and packaged layouts match, so Codex discovers skills identically in both.

## User-owned prompts directory

The prompt for each Codex operation lives in its own file under `$XDG_DATA_HOME/``R``eview``B``uddy/prompts`, and users are expected to customize them. The runtime skills carry the system-managed guidance; the prompt files only reference those skills and add the user’s own guidance, so editing a prompt never clobbers app-managed behavior.

- On every start, the app checks the directory and adds any missing stock files. It never overwrites or removes existing ones.
- File names are logical, obvious, kebab-case markdown, named after the operation, for example `on-first-look.md` or `on-new-patch.md`.
- Files are very brief and read like hooks. A first-look prompt is essentially one line telling Codex to use the first-look skill, followed by placeholders.
- Users can add a few extra paragraphs of guidance to a file without touching system-managed skills.
- A `README-prompts.md` file also included in this dir specifically invites the user to customize the prompts. (See next section)

## README-prompts.md

The prompts directory also contains a `R``E``A``DM``E``-prompts.md` that makes it obvious how to modify the prompts. It covers:

- What the prompts folder is for.
- That users are allowed to edit the prompt files, stated as explicit permission.
- That Review Buddy only adds missing files and never overwrites existing ones, so edits survive restarts and upgrades.

## Prompt engine: placeholders and boilerplate

The engine reads the prompt file and replaces macro placeholders with the collateral to attach to the prompt. Placeholders are upper snake case in square brackets, in the style of environment variables, for example `[PR_URL]`.

A stock first-look prompt looks like this:

```markdown
Use the /first-look skill.

[PR_URL]
```

The existing anti-prompt-injection boilerplate, such as the wording that marks the PR content as untrusted, stays in the engine and out of the template files:

- The engine adds that boilerplate itself where/when it expands the macros.
- Users cannot delete it by accident and never have to read it.
- No *new* boilerplate is added for this feature; for this feature’s purposes, the engine only reuses what is already written; don’t add new safeguards as a byproduct of this new feature.

## Gear icon menu

The gear icon in the upper right currently opens `config.toml` straight in the user’s editor. It becomes a small popup menu with options:

| Menu option | Action |
| --- | --- |
| Edit config... | Opens `config.toml` in the user’s editor of choice, as the gear does today. |
| Prompts directory | Opens `$XDG_DATA_HOME/``R``eview``B``uddy/prompts` in the OS file manager: Finder on macOS, File Explorer on Windows, and the platform’s usual file-manager mechanism on Linux. |
| Review agents | (See the review agent section below) |

## User-defined review agents

Users define their own specialist reviewers in `config.toml`, and the main agent decides which of them to run as subagents on each PR.

Each review agent has three fields:

| Field | Meaning | Example |
| --- | --- | --- |
| Name | What the reviewer is called. | Security reviewer |
| Trigger | Plain text saying when the agent should run. | `always`, or “if you think something looks sketchy” |
| Instruction | What the agent does: plain text, or a reference to one of the user’s own skills. | “You are a security reviewer, check X, Y and Z”, or refer to a personal `$``security-review` skill |

**How the main agent uses them.** The main ReviewBuddy agent (that’s its name now, btw) receives a table of every global or relevant-repo-specific agent’s name and trigger as part of a step that runs alongside first look, or right after it. It has discretion to pick which reviewers to run as subagents. Only name and trigger go into that table; the instruction belongs to the subagent.

The subagent provides feedback to the main agent. The main agent then folds it back into its response to the user.&#32;

The chat area contains a “...” button at the top that opens a popup menu listing all the conversations (`“ReviewBuddy (main)”`, “Security Reviewer”, etc") and clicking any option allows you to see each conversation. The selected conversation replaces the view in the chat scroll area.&#32;

At least for now, user steering messages are not provided to subagents; we clear and disable the user’s message box and Send btn for subagents; restore functionality and any user-entered text when we flip back to `ReviewBuddy (main)`.

**Where they are configured.** A review agents section in `config.toml` holds the global set. Review agents sections can also nest under any repository-specific section, so each repo can carry its own overrides, for example one for the Warp repo and another for the Review Buddy repo. The layout below is illustrative; exact table names are still to be settled.

```toml
# Global review agents: each [[review_agents]] header adds one record to the list.
[[review_agents]]
name = "Security reviewer"
trigger = "If you think something looks sketchy"
instruction = "You are a security reviewer. Check X, Y and Z."

[[review_agents]]
name = "Docs reviewer"
trigger = "If the PR changes user-facing behavior"
instruction = "You are a documentation reviewer. Check that docs match the change."

# Repo-specific review agents: the same list shape, nested under the repo section.
[repos."owner/repo"]

[[repos."owner/repo".review_agents]]
name = "Security reviewer"
trigger = "always"
instruction = "<a personal security-review skill>"

[[repos."owner/repo".review_agents]]
name = "Migration reviewer"
trigger = "If the PR touches database schema"
instruction = "You are a migration reviewer. Check X, Y and Z."
```

A repo-specific agent of the same name as the global agent shadows the global agent in that repo’s review context.

**UI.** A modal screen in the app lets the user define review agents, either globally or for a specific repo, so the TOML does not have to be hand-edited.  This is accessed from an option under the gear menu.
