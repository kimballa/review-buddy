---
name: setup-mcp
description: Register ReviewBuddy's local read-only MCP server for Codex or Claude Code.
---

Ask which client if unclear. Explain that sessions can read saved issues and agent replies for
any tracked PR. Call `SetupMcp` with `client` set to `codex` or `claude`, once per requested client.
ReviewBuddy chooses the local stdio command and requests explicit approval. Never edit
client files or run a fallback command. Respect denials. After success suggest starting a new
session and asking for open issues for an owner/repo#number.
