// Resolves ReviewBuddy's XDG config and data locations so a future CLI can share them.

import { isAbsolute, join } from "node:path";

/** Folder name used under both XDG roots. */
export const APP_FOLDER: string = "ReviewBuddy";

/** Resolved on-disk locations. */
export interface AppPaths {
  /** Directory holding `config.toml`. */
  configDir: string;
  /** Hand-editable TOML preferences file. */
  configFile: string;
  /** Directory holding the state database. */
  dataDir: string;
  /** SQLite state database file. */
  databaseFile: string;
}

/**
 * Resolves app paths using the XDG Base Directory rules on every platform.
 *
 * `XDG_CONFIG_HOME` and `XDG_DATA_HOME` are used only when set to absolute paths, as the
 * spec requires; otherwise `~/.config` and `~/.local/share` apply.
 *
 * @param env Environment variables to consult (normally `process.env`).
 * @param homeDir The user's home directory.
 * @param databaseName Database file name; demo mode uses a separate file.
 * @returns The resolved paths; directories are not created.
 */
export function resolveAppPaths(
  env: Readonly<Record<string, string | undefined>>,
  homeDir: string,
  databaseName: string = "state.sqlite",
): AppPaths {
  const configRoot: string = absoluteOr(env.XDG_CONFIG_HOME, join(homeDir, ".config"));
  const dataRoot: string = absoluteOr(env.XDG_DATA_HOME, join(homeDir, ".local", "share"));
  const configDir: string = join(configRoot, APP_FOLDER);
  const dataDir: string = join(dataRoot, APP_FOLDER);
  return {
    configDir,
    configFile: join(configDir, "config.toml"),
    dataDir,
    databaseFile: join(dataDir, databaseName),
  };
}

function absoluteOr(value: string | undefined, fallback: string): string {
  return value && isAbsolute(value) ? value : fallback;
}
