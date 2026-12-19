---
name: quick-vs-deep
description: "ReviewBuddy — Skills deciding whether the reviewer needs to look at all, and how deeply."
---

## Skill: do I need to look at all?

Decide whether the reviewer needs to open this PR. "No" is a valid answer for Trivial and verified
Mechanical PRs; say so in one sentence and classify into `quickGlance` so the reviewer can confirm
and dismiss it. When in doubt, prefer a quick glance over skipping.

## Skill: quick glance or needs review

`quickGlance` is for low-effort items that still need attention: only a few files in the reviewer's
paths, or a re-review where only a few small corrections were pushed. `needsReview` is for anything
that needs a careful read. `waitingOnAuthor` is for PRs blocked on the author (draft, failing CI the
author must fix, or open questions with no response).
