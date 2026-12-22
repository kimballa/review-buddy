---
name: follow-up
description: "ReviewBuddy — Follow-up skill: run when new commits or comments arrive on a tracked PR."
---

## Skill: follow-up look

New activity arrived since the last commit you reviewed. The patch below covers everything from the
last reviewed commit to the current head, even when several commits landed.

1. Summarize what changed, in proportion to its size.
2. Apply the feedback-addressed skill to the reviewer's comment threads.
3. Re-apply the triage-depth rules to the new patch only.
4. When acting as ReviewBuddy, use `ListIssues` to check existing local issues against the new
   activity. Use `EditIssue` to mark an issue resolved when the evidence confirms it has been
   addressed, or amend it when the finding still applies but its details have changed. Use
   `CreateIssue` only for problems the new patch introduces, or serious ones missed earlier. Do not
   raise minor findings on code you already reviewed.
5. End with one `reviewbuddy-classification` block whose `recommendation` is about the whole PR,
   not just the new patch or comments, and revise it if this turn changes the picture. A few
   corrections, or several simple one-liners that all implement the reviewer's feedback, belong in
   `quickGlance`. Leave `summary` empty unless the PR's purpose changed.

Read and apply [feedback-addressed](../feedback-addressed/SKILL.md), [triage-depth](../triage-depth/SKILL.md), [bottom-line](../bottom-line/SKILL.md), [directives](../directives/SKILL.md).
