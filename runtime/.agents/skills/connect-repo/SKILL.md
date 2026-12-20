---
name: connect-repo
description: Connect a repository to a user-provided local checkout or working directory.
---

Use the current PR's owner/repo, or ask the user which owner/repo in a detached chat.
Ask for the absolute checkout path if missing. Never infer a path from the patch or use
ReviewBuddy's runtime directory. Explain that approval grants future reviews read access.
Call `ProposeConfigChange` with key `working_directory`, value `{"repo":"owner/repo","path":"/absolute/path"}`
and a reason. Substitute the user's exact values. Approval in Proposals creates the repo
entry if needed and preserves personal paths. The checkout becomes available on the next PR turn.
