# Packaging

`pnpm package` runs the production build and electron-builder (config in `electron-builder.yml`). It
writes an unsigned `release/mac-arm64/ReviewBuddy.app` (on Apple silicon), a `.dmg`, and a `.zip` to
`release/` (gitignored). Do not copy the app into `/Applications`; the README tells users how.

## What ships

Only `dependencies` ship in the app (in `app.asar`), so renderer-only packages (bundled by Vite)
belong in `devDependencies`.

Neither agent CLI is bundled: each agent runs the user's own `codex` or `claude` (`[codex] path` or
`[claude] path`, else PATH; see `src/main/toolPaths.ts`). `electron-builder.yml` excludes the Codex
SDK's `@openai/codex` launcher and platform binary package, and `pnpm-workspace.yaml` skips the Claude
Agent SDK's. In dev, with no `codex` on PATH, the Codex SDK falls back to the copy pnpm installed in
`node_modules`; Claude has no fallback.

After changing packaging, list `app.asar` (`@electron/asar`'s `listPackage`) to confirm no `codex` or
`claude` binary ships.

## Smoke test

This captures the demo screenshots from a package without installing it, then quits:

```sh
REVIEWBUDDY_DEMO=1 REVIEWBUDDY_CAPTURE_DIR=/tmp/rb-shots \
  release/mac-arm64/ReviewBuddy.app/Contents/MacOS/ReviewBuddy --demo
```
