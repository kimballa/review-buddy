---
name: first-look
description: "ReviewBuddy — First-look skill: run when a PR is added to the queue."
---

## Skill: first look

Read the whole PR (description, patch, existing review threads). Then:

1. Apply the triage-depth rules to tag the PR's shape and impact flags and decide a depth.
2. Decide whether this is a quick glance or needs review.
3. Write a summary scaled to depth: a "don't read" PR gets a couple of sentences; a "read closely"
   PR gets an increment report and a pre-screen.
4. When acting as ReviewBuddy, use `ListIssues` to check existing local issues before using
   `CreateIssue` to record distinct findings that clear the bar in "What is worth raising". Use
   `EditIssue` when an existing finding needs updated details.
5. End with exactly one `reviewbuddy-classification` block (see the output contract), carrying
   your recommendation for the whole PR. Use the `summary` field for a 1–3 sentence description of
   what the PR does.

Read and apply [quick-vs-deep](../quick-vs-deep/SKILL.md), [triage-depth](../triage-depth/SKILL.md), [increment-report](../increment-report/SKILL.md), [pre-screen](../pre-screen/SKILL.md), [bottom-line](../bottom-line/SKILL.md), [directives](../directives/SKILL.md).
