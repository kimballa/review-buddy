# ReviewBuddy agent guide

ReviewBuddy is a local Electron + TypeScript + React app (electron-vite) for triaging pull
requests. See [README.md](README.md) for what it does and
[docs/requirements.md](docs/requirements.md) for the requirements.

## Setup

Requires Node 22.12+ and pnpm 11. The `gh` CLI must be signed in to run against real GitHub.

```sh
pnpm install
```

`pnpm-workspace.yaml` `allowBuilds` lists which dependency install scripts may run; add new
packages that need one there (or `false` to skip it), otherwise `pnpm install` fails.

## Build and test

Run these before committing; all must pass.

```sh
pnpm typecheck   # tsc for the main/preload/shared and the renderer projects
pnpm lint        # eslint
pnpm format:check # prettier --check (CI runs this; `pnpm format` fixes)
pnpm test        # vitest (unit tests in tests/)
pnpm build       # electron-vite production build into out/
pnpm format      # prettier --write on src, tests, scripts
```

- One test file: `pnpm vitest run tests/<file>.test.ts`; one case: add `-t "<name substring>"`.
- `pnpm test:renderer` runs the approval interaction test in a local Electron window with mock data.
  Run browser tests headless and Electron tests in hidden windows by default. Run tests that
  require native window focus, including `pnpm test:renderer`, on an isolated desktop or CI
  runner to preserve the user's desktop focus.
- Check formatting of specific files: `pnpm exec prettier --check <files>`.
- CI (`.github/workflows/ci.yml`) runs typecheck, lint, and test on PRs to `main` via
  `pull_request_target` (the workflow from `main`, read-only token, no secrets). Keep it that way:
  never add secrets, write permissions, or `${{ }}` of PR-controlled values inside `run:` steps.

## Running the app

- `pnpm dev` (or `bin/review-buddy-dev`, which runs `pnpm install` first) launches against your
  real config, database, `gh` login, and agent. It runs `electron-vite dev --watch`: renderer edits
  hot-reload, and main or preload edits rebuild and restart Electron.
- `pnpm demo` (or `bin/review-buddy-dev -- --demo`) launches with seeded fake PRs, a fake GitHub,
  and the fake agent in a temporary directory. Use it to check UI changes without touching real state.
- `bin/review-buddy-prod` installs, builds, and runs the production build (`pnpm start`).
- `bin/review-buddy` is the CLI entry point, shipped in the app; its commands live in
  `src/main/cli/`. Given a command, the two scripts above run it through `review-buddy`: `-dev` from
  the TypeScript sources (`scripts/runSource.mjs`), `-prod` after a build. Keep stdout to command
  output (the app's `log.info` writes there).
- `pnpm screenshots` builds and captures demo screenshots (`out/screenshots/`) in light and dark,
  including a tooltip, a message animating in, and the GitHub auth banner; look at them after UI
  changes. The capture steps are in `src/main/capture.ts`.

Demo and debugging environment variables:

| Variable | Effect |
| --- | --- |
| `REVIEWBUDDY_DEMO=1` | Same as `--demo` |
| `REVIEWBUDDY_DEMO_GH_AUTH=fail` | Demo `gh` acts signed out: every fetch fails and the auth banner shows |
| `REVIEWBUDDY_DEMO_GH_AUTH=missing` | Demo `gh` acts as if not installed |
| `REVIEWBUDDY_THEME=light\|dark` | Demo theme |
| `REVIEWBUDDY_CAPTURE_DIR=<dir>` | Capture screenshots into `<dir>` and quit (used by `pnpm screenshots`) |

Real config lives in `$XDG_CONFIG_HOME/ReviewBuddy/config.toml` (default `~/.config/...`) and
state in `$XDG_DATA_HOME/ReviewBuddy/state.sqlite` (default `~/.local/share/...`); dev runs use
these too. Demo runs use `$TMPDIR/ReviewBuddy-demo-<pid>/`.

## Packaging

`pnpm package` runs the production build and electron-builder (config in `electron-builder.yml`).
It writes an unsigned `release/mac-arm64/ReviewBuddy.app` (on Apple silicon), a `.dmg`, and a
`.zip` to `release/` (gitignored). Only `dependencies` ship in the app (in `app.asar`), so
renderer-only packages (bundled by Vite) belong in `devDependencies`. Neither agent CLI is
bundled: each agent runs the user's own `codex` or `claude` (`[codex] path` or `[claude] path`, else
PATH; see `src/main/toolPaths.ts`). `electron-builder.yml` excludes the Codex SDK's `@openai/codex`
launcher and platform binary package, and `pnpm-workspace.yaml` skips the Claude Agent SDK's. In dev,
with no `codex` on PATH, the Codex SDK falls back to the copy pnpm installed in `node_modules`; Claude
has no fallback. After changing packaging, list `app.asar` (`@electron/asar`'s `listPackage`) to
confirm no `codex` or `claude` binary ships.

Smoke-test a package without installing it; this captures the demo screenshots and quits:

```sh
REVIEWBUDDY_DEMO=1 REVIEWBUDDY_CAPTURE_DIR=/tmp/rb-shots \
  release/mac-arm64/ReviewBuddy.app/Contents/MacOS/ReviewBuddy --demo
```

Do not copy the app into `/Applications`; the README tells users how.

## App icon

`assets/icon.svg` is the hand-edited source. After editing it, re-render the PNG used by
electron-builder (which makes the `.icns` itself) and by the dev window and Dock:

```sh
rsvg-convert -w 1024 -h 1024 assets/icon.svg -o assets/icon.png   # brew install librsvg
```

## Layout

- `src/main/`: Electron main process: config, SQLite state, `gh` client, poller, agents, turn queue.
  The system prompt is in `prompts/`. The CLI in `cli/` and the MCP server in `mcp/` run outside
  Electron's app process, as does `daemon/`, which `review-buddy start` launches. Whatever the app and
  daemon share to run a `ReviewService` goes in `serviceHost.ts`. Neither may import `electron`.
- `src/preload/`: the validated IPC bridge exposed to the renderer.
- `src/renderer/`: React UI and styles.
- `src/shared/`: pure logic used by both sides (PR input parsing, sections, CI status, code refs).
- `tests/`: unit tests; keep logic in pure functions under `src/shared/` where possible so it can be tested without Electron.
- `bin/`: launcher scripts. `assets/`: app icons and README wordmarks.

## Conventions

- TypeScript throughout; fully type function signatures. `lowerCamelCase.ts` files, `UpperCamelCase.tsx` for components.
- One process per database runs the service, held by `reviewServiceLock.ts`. Everything else reads the
  database read-only and sends changes to that process (`mcp/prIntake.ts`). The lock file
  also holds the process id, which counts only while the lock is held.
- The agent never posts to GitHub; it defaults to a read-only sandbox with no network.
- Call `gh` only through `execFile` with an argument array, never a shell string.
- The renderer is sandboxed with context isolation; validate every IPC argument in the main process.
- In the main process, log through `log.info/warn/error` from `src/main/log.ts` (tagged,
  timestamped, secrets redacted), not bare `console` calls. Log what the app does, never prompts,
  diffs, PR bodies, replies, or tokens, and nothing per timer tick or UI event.
- Use the `Tooltip` component, not `title` attributes, for hover text.
- `data-reduced-motion="true"` on `<html>` turns off every animation and transition; the UI must
  still show its final state without them.
- Keep changes targeted. Append SQLite schema changes as forward-only Umzug migrations in
  `src/main/migrations/` and register them in order in `index.ts`. Keep compatibility logic out of store queries.
  Before changing the schema or SQL, read `.claude/skills/database-rules/SKILL.md`.
- In the README and other docs, summarize features; do not write laundry lists of every behavior or detail.
