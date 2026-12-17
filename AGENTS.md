# ReviewBuddy agent guide

ReviewBuddy is a local Electron + TypeScript + React app (electron-vite) for triaging pull
requests. See [README.md](README.md) for what it does and
[docs/review-buddy-requirements.md](docs/review-buddy-requirements.md) for the requirements.

## Setup

Requires Node 22.12+ and pnpm 11. The `gh` CLI must be signed in to run against real GitHub.

```sh
pnpm install
```

## Build and test

Run these before committing; all must pass.

```sh
pnpm typecheck   # tsc for the main/preload/shared and the renderer projects
pnpm lint        # eslint
pnpm test        # vitest (unit tests in tests/); use `pnpm vitest run tests/<file>` for one file
pnpm build       # electron-vite production build into out/
pnpm format      # prettier --write on src, tests, scripts
```

## Running the app

- `pnpm dev` launches against your real config, database, `gh` login, and agent.
- `pnpm demo` launches with seeded fake PRs, a fake GitHub, and the fake agent in a temporary
  directory. Use it to check UI changes without touching real state.
- `pnpm screenshots` builds and captures demo screenshots (`out/screenshots/`) in light and dark;
  look at them after UI changes.

## Layout

- `src/main/`: Electron main process: config, SQLite state, `gh` client, poller, agents, turn queue.
- `src/preload/`: the validated IPC bridge exposed to the renderer.
- `src/renderer/`: React UI and styles.
- `src/shared/`: pure logic used by both sides (PR input parsing, sections, CI status, code refs).
- `tests/`: unit tests; keep logic in pure functions under `src/shared/` where possible so it can be tested without Electron.

## Conventions

- TypeScript throughout; fully type function signatures. `lowerCamelCase.ts` files, `UpperCamelCase.tsx` for components.
- Nothing is ever posted to GitHub; the agent defaults to a read-only sandbox with no network.
- Call `gh` only through `execFile` with an argument array, never a shell string.
- The renderer is sandboxed with context isolation; validate every IPC argument in the main process.
- Keep changes targeted, and do not add database migration shims: the schema is created fresh.
