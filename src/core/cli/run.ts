// The commands of the `review-buddy` CLI.

import { execFile } from "node:child_process";
import { resolve } from "node:path";
import { parseArgs, promisify } from "node:util";
import { resolveQuasiKey } from "../../shared/quasiKey";
import { ConfigFile } from "../config";
import type { AppConfig } from "../config";
import { applyOverrides, parseOverrides, splitOverrideArguments } from "../configOverrides";
import { commandThroughApp, isTurnUnderWay } from "../mcp/prIntake";
import type { ServiceCommand } from "../mcp/serviceCommands";
import type { AppPaths } from "../paths";
import { isServiceRunning, stopRunningService } from "../reviewServiceLock";
import { checkToolPath } from "../toolPaths";
import { formatIssues, listIssues } from "./issueList";
import { formatLatest, formatPrList, formatPrStatus, latestTurn, listPrs, prStatus } from "./prs";
import { daemonLogFile, startDaemon } from "./service";

const DAEMON_COMMANDS = `Service:
  start [--config <file>] [-X:key=value ...]
                              Run ReviewBuddy in the background, without a window; each -X
                              overrides a config.toml setting for this run
  stop                        Stop ReviewBuddy, whether in the background or the app
  status                      Print Running or Stopped`;

const PR_COMMANDS = `Pull requests:
  pr list [--all]             List tracked pull requests; --all includes Done
  pr add <pr or URL>          Track a pull request and start its first look; a stack
                              URL adds the whole stack and prints each new one
  pr drop <pr>                Stop tracking a pull request
  pr close <pr>               Move a pull request to Done (it stays as it is on GitHub)
  pr status <pr>              Show the recommendation, issue counts, CI, and summary
  pr latest <pr>              Show the latest turn's status and reply`;

const ISSUE_COMMANDS = `Issues:
  issue list [--all] [--pr <pr>]
                              List open issues on pull requests that are not Done; --all
                              includes resolved issues and Done
  issue add --pr <pr> <text>  File an issue
  issue close <number>        Mark an issue resolved`;

const PR_FORMAT = "<pr> is owner/repo#123, repo#123 (your repository), or 123 (in default_repo).";

const USAGE = `Usage: review-buddy <command> [options]

${DAEMON_COMMANDS}

${PR_COMMANDS}

${ISSUE_COMMANDS}

${PR_FORMAT}
Add \`--json\` to any command for JSON output.
Use \`review-buddy help\` for more info on various topics.
Modification commands require ReviewBuddy to be running. See \`review-buddy help daemon\`.`;

const HELP_TOPICS = new Map([
  ["pr", `${PR_COMMANDS}\n\n${PR_FORMAT}\nExample: review-buddy pr status owner/repo#123`],
  [
    "issue",
    `${ISSUE_COMMANDS}\n\nExample: review-buddy issue add --pr owner/repo#123 "Check retry handling"`,
  ],
  [
    "daemon",
    `${DAEMON_COMMANDS}

The app and the background service share the same config and database. Start one
to add or change PRs and issues. Run review-buddy status to check whether either
is running. The background service writes daemon.log beside state.sqlite.`,
  ],
  [
    "mcp",
    `MCP lets Codex and Claude Code track PRs and read ReviewBuddy's findings.
Open ReviewBuddy, ask it to /setup-mcp for your client, then start a new session
in that client. Try asking it to add owner/repo#123 to ReviewBuddy.

Tools such as list_issues and latest_analysis can read saved results at any time.
Tools that make changes, such as add_pr and respond_to_issue, need the app or
background service running. See review-buddy help daemon.`,
  ],
  [
    "config",
    `ReviewBuddy reads $XDG_CONFIG_HOME/ReviewBuddy/config.toml, which defaults to
~/.config/ReviewBuddy/config.toml. Use Settings → Edit config in the app, or edit
the file directly and restart. Set default_repo = "owner/repo" to use bare PR numbers.

For a single background run, use review-buddy start --config <file> to layer
another TOML file over your usual settings. Repeat -X:key=value to override
individual settings, as in review-buddy start -X:poll_interval_seconds=120.`,
  ],
]);

/** Widest text, even on a wide terminal. */
const MAX_WIDTH = 100;
const MIN_WIDTH = 40;

/** Output of one command. */
export interface CliResult {
  /** Exit code: 0 success, 1 failure, 2 wrong usage. */
  code: number;
  stdout: string;
  stderr: string;
}

/** What the CLI takes from its surroundings. */
export interface CliEnvironment {
  paths: AppPaths;
  /** Program and arguments that run the daemon. */
  daemonCommand: string[];
  /** Terminal width; undefined when output is not a terminal. */
  columns?: number;
  /** The GitHub username `gh` is signed in as. */
  ghLogin?: (config: AppConfig) => Promise<string>;
}

const OPTIONS = {
  all: { type: "boolean" },
  config: { type: "string" },
  json: { type: "boolean" },
  pr: { type: "string" },
} as const;

/** What a command was given, after parsing. */
interface Invocation {
  env: CliEnvironment;
  /** The positional argument, for commands that take one. */
  argument: string;
  all: boolean;
  json: boolean;
  pr?: string;
  config?: string;
  /** `-X:key=value` arguments, for `start`. */
  overrides: string[];
  width: number;
}

interface Command {
  /** Options it takes besides --json, which every command takes. */
  options?: Exclude<keyof typeof OPTIONS, "json">[];
  takesOverrides?: boolean;
  /** What the one positional argument is, when the command takes one. */
  argument?: string;
  /** Returns the text to print. */
  run: (call: Invocation) => Promise<string> | string;
}

async function ghLogin(config: AppConfig): Promise<string> {
  const gh = checkToolPath(config.tools.ghPath, "[tools] gh_path");
  if (!gh.ok) throw new Error(gh.error);
  // Not the app's gh runner, which logs to stdout.
  const { stdout } = await promisify(execFile)(gh.path ?? "gh", ["api", "user", "--jq", ".login"], {
    timeout: 15_000,
  });
  return stdout.trim();
}

/** Expands a quasikey, reading the config and asking `gh` only as far as the input needs. */
async function fullKey(input: string, env: CliEnvironment): Promise<string> {
  let config: AppConfig | undefined;
  const load = (): AppConfig => (config ??= new ConfigFile(env.paths.configFile).read());
  return resolveQuasiKey(input, {
    defaultRepo: () => load().defaultRepo,
    // As in the app, reviewer_login names the user when set.
    login: async () => {
      const { reviewerLogin } = load();
      if (reviewerLogin) return reviewerLogin;
      try {
        const login = await (env.ghLogin ?? ghLogin)(load());
        if (login) return login;
      } catch {
        // Reported below with what to do about it.
      }
      throw new Error(
        "Could not get your GitHub username from gh. Run `gh auth login`, or use owner/repo#123.",
      );
    },
  });
}

function checkOverrides(overrides: string[], paths: AppPaths, file?: string): void {
  const config = new ConfigFile(paths.configFile).read();
  try {
    applyOverrides(file ? new ConfigFile(file).read(config) : config, parseOverrides(overrides));
  } catch (error) {
    throw new UsageError((error as Error).message, { cause: error });
  }
}

/** Has the running service make a change, and returns the outcome to print. */
async function change(call: Invocation, command: ServiceCommand): Promise<string> {
  const result = await commandThroughApp(call.env.paths.databaseFile, command);
  if (!result.ok) throw new PartialError(result.error, result.prs);
  return show(call, result.data, () => result.message);
}

function show<T>(call: Invocation, value: T, format: (value: T) => string): string {
  return call.json ? JSON.stringify(value, null, 2) : format(value);
}

const COMMANDS: Record<string, Command> = {
  start: {
    options: ["config"],
    takesOverrides: true,
    run: async (call) => {
      const { paths, daemonCommand } = call.env;
      // Checked here too, since the daemon could only report a mistake in its log.
      const path = call.config === undefined ? undefined : resolve(call.config);
      if (path || call.overrides.length) checkOverrides(call.overrides, paths, path);
      const overrides = [...(path ? ["--config", path] : []), ...call.overrides];
      const alreadyRunning = "ReviewBuddy is already running, so overrides would do nothing. Stop it first.";
      if (overrides.length && isServiceRunning(paths.databaseFile)) throw new Error(alreadyRunning);
      const changed = await startDaemon(paths, [...daemonCommand, ...overrides]);
      if (overrides.length && !changed) throw new Error(alreadyRunning);
      // The app, which may be what is already running, does not write this log.
      const log = changed ? { log: daemonLogFile(paths) } : {};
      return show(call, { status: "running", changed, ...log }, () =>
        changed ? `Started. Log: ${log.log}` : "ReviewBuddy is already running.",
      );
    },
  },
  stop: {
    run: async (call) => {
      const changed = await stopRunningService(call.env.paths.databaseFile);
      return show(call, { status: "stopped", changed }, () =>
        changed ? "Stopped." : "ReviewBuddy was not running.",
      );
    },
  },
  status: {
    run: (call) => {
      const running = isServiceRunning(call.env.paths.databaseFile);
      return show(call, { status: running ? "running" : "stopped" }, () => (running ? "Running" : "Stopped"));
    },
  },
  "pr list": {
    options: ["all"],
    run: (call) =>
      show(call, listPrs(call.env.paths.databaseFile, call.all), (prs) => formatPrList(prs, call.all)),
  },
  "pr add": {
    argument: "a pull request",
    run: async (call) => {
      // URLs go through whole, since one may name a stack.
      const isUrl = /^https?:\/\//i.test(call.argument);
      const pr = isUrl ? call.argument : await fullKey(call.argument, call.env);
      return change(call, { type: "pr-add", pr });
    },
  },
  "pr drop": {
    argument: "a pull request",
    run: async (call) => change(call, { type: "pr-drop", pr: await fullKey(call.argument, call.env) }),
  },
  "pr close": {
    argument: "a pull request",
    run: async (call) => change(call, { type: "pr-close", pr: await fullKey(call.argument, call.env) }),
  },
  "pr status": {
    argument: "a pull request",
    run: async (call) =>
      show(call, prStatus(call.env.paths.databaseFile, await fullKey(call.argument, call.env)), (pr) =>
        formatPrStatus(pr, call.width),
      ),
  },
  "pr latest": {
    argument: "a pull request",
    run: async (call) => {
      const key = await fullKey(call.argument, call.env);
      const { databaseFile } = call.env.paths;
      const working = await isTurnUnderWay(databaseFile, key);
      return show(call, latestTurn(databaseFile, key, working), (turn) =>
        formatLatest(key, turn, call.width),
      );
    },
  },
  "issue list": {
    options: ["all", "pr"],
    run: async (call) => {
      const pr = call.pr === undefined ? undefined : await fullKey(call.pr, call.env);
      const options = { pr, all: call.all };
      return show(call, listIssues(call.env.paths.databaseFile, options), (issues) =>
        formatIssues(issues, options, call.width),
      );
    },
  },
  "issue add": {
    options: ["pr"],
    argument: "the issue text, in quotes",
    run: async (call) => {
      if (call.pr === undefined) throw new UsageError("issue add needs --pr");
      if (!call.argument.trim()) throw new UsageError("issue add needs the issue text");
      return change(call, {
        type: "issue-add",
        pr: await fullKey(call.pr, call.env),
        body: call.argument,
      });
    },
  },
  "issue close": {
    argument: "an issue number",
    run: async (call) => {
      const id = Number(/^#?(\d+)$/.exec(call.argument.trim())?.[1]);
      if (!Number.isSafeInteger(id) || id < 1)
        throw new UsageError(`not an issue number: ${call.argument}. \`review-buddy issue list\` shows them`);
      return change(call, { type: "issue-close", id });
    },
  },
};

/** A command that failed, perhaps after adding some PRs. */
class PartialError extends Error {
  constructor(
    message: string,
    readonly prs?: string[],
  ) {
    super(message);
  }
}

/** The command was typed wrong; its message is shown with the usage. */
class UsageError extends Error {}

function parse(argv: string[], env: CliEnvironment): { command: Command; call: Invocation } | string {
  const { overrides, rest: args } = splitOverrideArguments(argv);
  let parsed;
  try {
    parsed = parseArgs({
      args,
      allowPositionals: true,
      options: { ...OPTIONS, help: { type: "boolean", short: "h" } },
    });
  } catch (error) {
    throw new UsageError((error as Error).message, { cause: error });
  }
  const { values, positionals } = parsed;
  if (positionals[0] === "help") {
    if (
      positionals.length > 2 ||
      overrides.length ||
      values.all ||
      values.config !== undefined ||
      values.pr !== undefined
    )
      throw new UsageError("help takes only an optional topic");
    const topic = positionals[1];
    if (topic === undefined) {
      const topics = [...HELP_TOPICS.keys()];
      return values.json
        ? JSON.stringify({ topics }, null, 2)
        : `Usage: review-buddy help <topic>\n\nTopics:\n  ${topics.join("\n  ")}`;
    }
    const help = HELP_TOPICS.get(topic);
    if (help === undefined) throw new UsageError(`unknown help topic: ${topic}`);
    return values.json ? JSON.stringify({ topic, help }, null, 2) : help;
  }
  if (values.help || !argv.length) return USAGE;
  const words = Object.hasOwn(COMMANDS, positionals[0] ?? "") ? 1 : 2;
  const name = positionals.slice(0, words).join(" ");
  if (!Object.hasOwn(COMMANDS, name))
    throw new UsageError(name ? `unknown command: ${name}` : "missing command");
  const command = COMMANDS[name];
  for (const option of ["all", "config", "pr"] as const)
    if (values[option] !== undefined && !command.options?.includes(option))
      throw new UsageError(`${name} does not take --${option}`);
  if (overrides.length && !command.takesOverrides)
    throw new UsageError(`${name} does not take -X. Only \`review-buddy start\` does`);
  const rest = positionals.slice(words);
  if (rest.length !== (command.argument ? 1 : 0))
    throw new UsageError(
      command.argument ? `${name} takes one argument: ${command.argument}` : `${name} takes no arguments`,
    );
  return {
    command,
    call: {
      env,
      argument: rest[0] ?? "",
      all: values.all ?? false,
      json: values.json ?? false,
      pr: values.pr,
      config: values.config,
      overrides,
      width: Math.max(MIN_WIDTH, Math.min(env.columns || MAX_WIDTH, MAX_WIDTH)),
    },
  };
}

/**
 * Runs one CLI command.
 *
 * @param argv Arguments after the program name.
 * @param env Paths and terminal details.
 * @returns What to print and the exit code; never rejects.
 */
export async function runCli(argv: string[], env: CliEnvironment): Promise<CliResult> {
  try {
    const parsed = parse(argv, env);
    const output = typeof parsed === "string" ? parsed : await parsed.command.run(parsed.call);
    return { code: 0, stdout: output + "\n", stderr: "" };
  } catch (error) {
    const wrongUsage = error instanceof UsageError;
    const code = wrongUsage ? 2 : 1;
    // Read from argv, since the error may be that it could not be parsed.
    const end = argv.indexOf("--");
    if (argv.slice(0, end < 0 ? undefined : end).includes("--json"))
      return {
        code,
        stdout:
          JSON.stringify(
            { error: (error as Error).message, prs: error instanceof PartialError ? error.prs : undefined },
            null,
            2,
          ) + "\n",
        stderr: "",
      };
    const message = `review-buddy: ${(error as Error).message}\n`;
    return { code, stdout: "", stderr: wrongUsage ? `${message}\n${USAGE}\n` : message };
  }
}
