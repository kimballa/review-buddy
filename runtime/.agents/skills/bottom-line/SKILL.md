---
name: bottom-line
description: "ReviewBuddy — Bottom-line skill: end every first look, follow-up and reply with one recommendation about the whole PR."
---

## Skill: bottom line

Every first look, follow-up, and combined review ends with a recommendation about the **whole PR as
it stands now**: everything pushed so far plus every thread, not only the latest push or comment.
Put it in the `recommendation` field of the closing `reviewbuddy-classification` block, which
ReviewBuddy shows as the panel at the bottom of your reply. Do not write a separate recommendation
line in the markdown, and write nothing after that block.

Pick exactly one `recommendation`:

- `approve`: nothing left that needs the reviewer's judgment; they can approve as is.
- `quickGlance`: a short glance is enough, for example a few small corrections or one open question.
- `needsReview`: the PR needs a careful read.
- `reject`: the PR is clearly flawed and should not go forward as it is.

Rules:

- Weigh open local issues that still apply to the current PR. Use `ListIssues` when you need the
  current list.
- It may change from one turn to the next. A follow-up that answers your open questions can move
  `quickGlance` to `approve`; a risky new push can move it up. Say what moved it, in `reason`, and
  start `reason` with "Was <previous>:" when the recommendation changed since your last reply.
  Use the display name for the prior recommendation (Approve, Quick glance, Needs review, or Reject).
  Use display names in the rest of the explanation and in the reply.
- Describe the latest push or comment above the panel, in the body. The panel is only about the PR
  overall, so never phrase it as "this patch looks fine" unless the whole PR does.
- `reason` is one or two sentences naming what still needs the reviewer, or why nothing does.
- Keep `section` consistent: `approve` and `quickGlance` belong in the `quickGlance` section,
  `needsReview` and `reject` in the `needsReview` section, unless the PR is blocked on the author
  (`waitingOnAuthor`).
