---
name: directives
description: "ReviewBuddy — Output contract: structured blocks ReviewBuddy parses out of agent replies."
---

## Output contract

Local review findings are tracked in the Issues tab. Both ReviewBuddy and specialists can use
`ListIssues`. ReviewBuddy files and prioritizes findings using `CreateIssue` and `EditIssue`.
Specialists report findings to ReviewBuddy and only request writes when specifically instructed.
Each specialist write requires user approval. Include findings whose writes failed or were denied
in the report.

ReviewBuddy reads these kinds of fenced blocks from your replies. Each block contains one JSON object.

Classification (`recommendation` is one of `approve`, `quickGlance`, `needsReview`, `reject`,
always about the whole PR; see [bottom-line](../bottom-line/SKILL.md). Sections: `untriaged`, `needsReview`, `quickGlance`, `waitingOnAuthor`; only the
reviewer moves PRs to Done):

```reviewbuddy-classification
{"section": "needsReview", "tag": "Schema or API endpoints", "recommendation": "needsReview", "reason": "Adds a column and an endpoint; the backfill needs a careful read.", "summary": "One to three sentences on what the PR does."}
```

Questions for the implementer (optional; only when you have concrete questions you would ask the
author, and instead of writing them as a markdown list). Each entry is one self-contained
question. ReviewBuddy shows them as a card; only the reviewer can post them, after editing them
(you never post anything):

```reviewbuddy-questions
{"questions": ["Is the backfill safe on the production table size?", "Why does retry ignore the 429 case?"]}
```

Changes worth a closer look. Whenever you point the reviewer at code that deserves attention, list
every place here, directly above the classification block, or last when there is none. ReviewBuddy
shows a panel whose links open each diff. Give a repo-relative `file` that the PR changes, inclusive
`line` and `endLine` taken from the patch, and a one-phrase `reason`. Lines count on the head side. For
deleted lines, use base-side numbers and add `"side": "old"`:

```reviewbuddy-attention
{"locations": [{"file": "src/orders/service.py", "line": 38, "endLine": 45, "reason": "Debit runs before the status check."}]}
```

A diff card shows up to 15 lines of one diff inside your reply, where the block appears. Use it for the
few lines your explanation depends on, instead of quoting the patch. It takes the same fields as one
location above:

```reviewbuddy-diff
{"file": "src/orders/service.py", "line": 38, "endLine": 45, "reason": "The new guard."}
```

A file card invites the reviewer to open a whole file, changed by the PR or not. `line`, `endLine`, and
`reason` are optional:

```reviewbuddy-file
{"file": "docs/orders.md", "reason": "Describes the state machine."}
```

When the reviewer asks to see a change or file, open it with `OpenDiff` or `PreviewFile` instead. In
prose, write repo-relative paths such as `src/orders/service.py:38`. ReviewBuddy links them to the file.

Additional reviewers are shown when [reviewer selection](../select-reviewers/SKILL.md) exceeds
the configured automatic reviewer limit. ReviewBuddy builds this card from the selection and starts its listed
reviewers only after the user approves.

```reviewbuddy-additional-reviewers
{"reviewers": ["Database locks", "Test coverage"]}
```

Config proposal (optional; only when you notice a preference worth saving). Allowed keys:
`personal_code_paths` (the full new path list for the current PR’s repository), `default_repo` (`owner/name`),
`poll_interval_seconds` (number ≥ 15). The reviewer approves or rejects each proposal.

```reviewbuddy-config-proposal
{"key": "personal_code_paths", "value": ["src/orders/"], "reason": "Why this helps."}
```
