# Running ReviewBuddy during development

The `gh` CLI must be signed in to run against real GitHub.

- `pnpm dev` (or `bin/review-buddy-dev`, which runs `pnpm install` first) launches against your real
  config, database, `gh` login, and agent. It runs `electron-vite dev --watch`: renderer edits
  hot-reload, and app, core, or preload edits rebuild and restart Electron.
- `pnpm demo` (or `bin/review-buddy-dev -- --demo`) launches with seeded fake PRs, a fake GitHub, and
  the fake agent in `$TMPDIR/ReviewBuddy-demo-<pid>/`. Use it to check UI changes without touching
  real state.
- `bin/review-buddy-prod` installs, builds, and runs the production build.
- `bin/review-buddy` is the CLI entry point, shipped in the app; its commands live in
  `src/core/cli/`. Given a command, the `-dev` and `-prod` scripts run it from the TypeScript sources
  or after a build.

Dev runs use the real config and state; see the [README](../README.md#storage-and-configuration).

## Screenshots

`pnpm screenshots` builds and captures demo screenshots (`out/screenshots/`) in light and dark,
including a tooltip, a message animating in, and the GitHub auth banner. The capture steps are in
`src/app/capture.ts`.

## Demo and debugging variables

| Variable | Effect |
| --- | --- |
| `REVIEWBUDDY_DEMO=1` | Same as `--demo` |
| `REVIEWBUDDY_DEMO_GH_AUTH=fail` | Demo `gh` acts signed out: every fetch fails and the auth banner shows |
| `REVIEWBUDDY_DEMO_GH_AUTH=missing` | Demo `gh` acts as if not installed |
| `REVIEWBUDDY_THEME=light\|dark` | Demo theme |
| `REVIEWBUDDY_CAPTURE_DIR=<dir>` | Capture screenshots into `<dir>` and quit (used by `pnpm screenshots`) |
