# CI

`.github/workflows/ci.yml` runs typecheck, lint, format check, and tests on pull requests to `main`,
pushes to `main`, and manual runs. Pull requests use the `pull_request` trigger with a read-only token.
Keep it that way: never add secrets or write permissions, and never put `${{ }}` of PR-controlled
values inside `run:` steps.
