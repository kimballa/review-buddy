// `-X:key=value` arguments, which change config settings for one run without saving them. A
// `--config` file is a set of them written as TOML.

import { isAbsolute } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { parse, stringify } from "smol-toml";
import { REPO_PATTERN } from "../shared/prInput";
import { defaultConfig, parseConfig, renderConfig } from "./config";
import type { AppConfig } from "./config";

/** One setting to lay over the config file. */
export interface ConfigOverride {
  /** Key as nested table names, e.g. `["codex", "model"]`. */
  path: string[];
  value: unknown;
  /** The key as typed, for messages. */
  key: string;
}

type Table = Record<string, unknown>;

/** A config with every setting present, to tell which keys exist and which hold text. */
const TEMPLATE = parse(
  renderConfig({
    ...defaultConfig(),
    prefersReducedMotion: false,
    window: { listWidth: 1, width: 1, height: 1, x: 1, y: 1, maximized: false },
  }),
) as Table;

const REPO_TEMPLATE: Table = { personal_code_paths: [], working_directory: "" };

const REFUSED: Record<string, string> = {
  "agent.github_token": "Command lines are visible to other users, so set it in the config file.",
  "agent.auto_approve": "ReviewBuddy always works in Auto mode in the background.",
};

function isTable(value: unknown): value is Table {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Reads a value from nested tables, or undefined when any part is missing. */
function valueAt(data: Table, path: string[]): unknown {
  let value: unknown = data;
  for (const name of path) {
    if (!isTable(value) || !Object.hasOwn(value, name)) return undefined;
    value = value[name];
  }
  return value;
}

/** The names in a dotted TOML key, e.g. `repos."o/r".working_directory`. */
function keyPath(key: string): string[] {
  const path: string[] = [];
  try {
    let value: unknown = parse(`${key} = 0`);
    while (isTable(value)) {
      const [name, ...others] = Object.keys(value);
      if (name === undefined || others.length) return [];
      path.push(name);
      value = value[name];
    }
  } catch {
    return [];
  }
  // Repositories are stored in lowercase.
  return path[0] === "repos" ? path.map((name, index) => (index === 1 ? name.toLowerCase() : name)) : path;
}

function tomlValue(text: string): unknown {
  try {
    const data = parse(`v = ${text}`);
    return Object.keys(data).length === 1 ? data.v : undefined;
  } catch {
    return undefined;
  }
}

function parseOverride(argument: string): ConfigOverride {
  const [, key, text] = /^-X:([^=]+)=(.*)$/s.exec(argument) ?? [];
  if (key === undefined) throw new Error(`Expected -X:key=value but got ${argument.split("=")[0]}.`);
  const path = keyPath(key);
  const refusal = REFUSED[path.join(".")];
  if (refusal) throw new Error(`-X cannot set ${key}. ${refusal}`);
  const isRepo = path[0] === "repos" && path.length === 3 && REPO_PATTERN.test(path[1]);
  const example = isRepo ? valueAt(REPO_TEMPLATE, path.slice(2)) : valueAt(TEMPLATE, path);
  if (!path.length || example === undefined || isTable(example))
    throw new Error(`${key} is not a config setting that -X can change.`);
  const value = tomlValue(text);
  // max_tool_calls is a number, or "" for no limit.
  const wantsText = typeof example === "string" && path.join(".") !== "agent.max_tool_calls";
  return { key, path, value: value === undefined || (wantsText && typeof value !== "string") ? text : value };
}

/** A key as TOML writes it, quoted unless it can be bare. */
function tomlKey(name: string): string {
  return /^[\w-]+$/.test(name) ? name : JSON.stringify(name);
}

function tableArguments(data: Table, path: string[]): string[] {
  return Object.entries(data).flatMap(([name, value]) => {
    const names = [...path, tomlKey(name)];
    // A date is an object too, but it is a value.
    if (isTable(value) && !(value instanceof Date)) return tableArguments(value, names);
    return [`-X:${names.join(".")}=${stringify({ v: value }).replace(/^v = /, "").trim()}`];
  });
}

/**
 * Writes out a TOML document as the `-X:key=value` arguments that set the same things.
 *
 * @param text TOML laid out like the config file; only the settings it has are included.
 * @throws Error when the text is not valid TOML.
 */
export function tomlOverrideArguments(text: string): string[] {
  let data: Table;
  try {
    data = parse(text) as Table;
  } catch {
    // TOML parser diagnostics can include literal values from the file.
    throw new Error("The file is not valid TOML.");
  }
  return tableArguments(data, []);
}

/**
 * Takes `-X:key=value` arguments out of a command line.
 *
 * @param args Arguments, of which those after `--` are left alone.
 * @returns The `-X` arguments, and the others in order.
 */
export function splitOverrideArguments(args: string[]): { overrides: string[]; rest: string[] } {
  const end = args.indexOf("--");
  const isOverride = (arg: string, index: number): boolean =>
    arg.startsWith("-X") && (end < 0 || index < end);
  return {
    overrides: args.filter(isOverride),
    rest: args.filter((arg, index) => !isOverride(arg, index)),
  };
}

/**
 * Parses `-X:key=value` arguments.
 *
 * @throws Error when one is malformed, or names a setting that does not exist or cannot be overridden.
 */
export function parseOverrides(args: string[]): ConfigOverride[] {
  return args.map(parseOverride);
}

/**
 * Lays overrides over a configuration. The result is for use in memory and must not be saved.
 *
 * @param config Configuration from the file; not mutated.
 * @param overrides Settings to change; the last one for a key wins.
 * @throws Error when a value is not valid for its setting.
 */
export function applyOverrides(config: AppConfig, overrides: readonly ConfigOverride[]): AppConfig {
  if (!overrides.length) return config;
  const data = parse(renderConfig(config)) as Table;
  const last = new Map(overrides.map((override) => [override.path.join("\n"), override]));
  for (const { path, value } of last.values()) {
    let table = data;
    for (const name of path.slice(0, -1)) table = (table[name] ??= {}) as Table;
    table[path[path.length - 1]] = value;
  }
  const result = parseConfig(stringify(data));
  // The parser replaces bad values with defaults, so check that each one survived.
  const applied = parse(renderConfig(result)) as Table;
  for (const { key, path, value } of last.values()) {
    const name = path.join(".");
    if (
      !isDeepStrictEqual(valueAt(applied, path), value) ||
      (name === "default_repo" && value !== "" && !REPO_PATTERN.test(String(value))) ||
      (name === "agent.patch_temp_directory" && value !== "" && !isAbsolute(String(value)))
    )
      throw new Error(`Invalid value for ${key}.`);
  }
  return result;
}
