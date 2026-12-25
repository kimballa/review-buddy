---
name: show-motd
description: Show the user an eligible tip of the day in the current ReviewBuddy conversation.
---

Call `ShowTip` once. ReviewBuddy checks MCP registration, the PR checkout, available
reviewers and installed agents and displays the eligible card with dismissal controls. The app enforces one tip
per conversation and one new appearance per tip per day. Never repeat the tip in chat,
bypass dismissal or start setup without a user request. If the tool returns a null tip, say
nothing about tips. If there is nothing else to answer, return exactly `none` as the entire
reply. ReviewBuddy suppresses that reply.
