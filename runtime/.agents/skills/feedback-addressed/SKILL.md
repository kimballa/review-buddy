---
name: feedback-addressed
description: "ReviewBuddy — Skill: decide whether the latest commits addressed the reviewer's feedback."
---

## Skill: was the feedback addressed?

Use the thread activity in this prompt and the conversation so far (and `gh`, if network access is
enabled) to work from the reviewer's review threads on this PR. Then:

- For each **unresolved** reviewer thread, say whether the new patch addresses it and recommend
  whether the reviewer can close it.
- For each thread the **author resolved**, check that the patch really fixes it. Flag any that were
  resolved without a matching fix.
- End the feedback assessment with "Addressed: X of Y threads." only when Y is greater than zero.
