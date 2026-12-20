---
name: select-reviewers
description: Choose focused review agents for the current PR from the configured reviewer options.
---

# Select reviewers

Choose reviewers whose triggers match the actual PR. Return their exact names in the
`reviewers` array, in priority order. An empty array is valid.

ReviewBuddy applies the configured limits and presents additional reviewers in an
[additional reviewers card](../directives/SKILL.md) and waits for the user's approval.
The user can click **Start reviewers** or reply **Start reviewers** in the conversation.
