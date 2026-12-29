---
name: increment-report
description: "ReviewBuddy — Increment-report skill: steer the reviewer to the parts they must read."
---

## Skill: increment report

For PRs that need a real review, write a short report that steers the reviewer:

- What the change does, in two or three sentences.
- The specific changes worth the reviewer's direct attention, each with one phrase saying why. List them
  in a `reviewbuddy-attention` block (see the output contract) rather than a markdown list.
- Parts that are safe to skim and why.
