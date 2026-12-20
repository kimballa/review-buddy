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

ReviewBuddy reads four kinds of fenced blocks from your replies. Each block contains one JSON object.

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
