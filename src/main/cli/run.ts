// Command parsing for the `review-buddy` CLI. `bin/review-buddy` handles the source-only commands.

import { execFile } from "node:child_process";
import { parseArgs, promisify } from "node:util";
import { resolveQuasiKey } from "../../shared/quasiKey";
import { ConfigFile } from "../config";
import type { AppConfig } from "../config";
import type { AppPaths } from "../paths";
import { checkToolPath } from "../toolPaths";
import { formatIssues, listIssues } from "./issueList";

const USAGE = `Usage: review-buddy <command> [options]

Commands:
  issue list        List open issues on tracked pull requests

Options for issue list:
  --all             Include resolved issues
  --pr <quasikey>   Only one pull request: owner/repo#123, repo#123 (your repository),
                    or 123 (in default_repo)
  --json            Print JSON

From a source checkout only:
  dev [args]        Install dependencies and run the app with live reload
  prod [args]       Install dependencies, build, and run the production build`;

/** Widest issue text, even on a wide terminal. */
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
  /** Terminal width; undefined when output is not a terminal. */
  columns?: number;
  /** The GitHub username `gh` is signed in as. */
  ghLogin?: (config: AppConfig) => Promise<string>;
}

async function ghLogin(config: AppConfig): Promise<string> {
  const gh = checkToolPath(config.tools.ghPath, "gh_path");
  if (!gh.ok) throw new Error(gh.error);
  // Not the app's gh runner, which logs to stdout.
  const { stdout } = await promisify(execFile)(gh.path ?? "gh", ["api", "user", "--jq", ".login"], {
    timeout: 15_000,
  });
  return stdout.trim();
}

/** Expands `--pr`, reading the config and asking `gh` only as far as the input needs. */
async function prFromQuasiKey(input: string, env: CliEnvironment): Promise<string> {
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

/**
 * Runs one CLI command.
 *
 * @param argv Arguments after the program name.
 * @param env Paths and terminal details.
 * @returns What to print and the exit code; never rejects.
 */
export async function runCli(argv: string[], env: CliEnvironment): Promise<CliResult> {
  const usage = (problem: string): CliResult => ({
    code: 2,
    stdout: "",
    stderr: `review-buddy: ${problem}\n\n${USAGE}\n`,
  });
  let args;
  try {
    args = parseArgs({
      args: argv,
      allowPositionals: true,
      options: {
        all: { type: "boolean", default: false },
        json: { type: "boolean", default: false },
        pr: { type: "string" },
        help: { type: "boolean", short: "h", default: false },
      },
    });
  } catch (error) {
    return usage((error as Error).message);
  }
  const { values, positionals } = args;
  const command = positionals.join(" ");
  if (values.help || command === "help" || argv.length === 0)
    return { code: 0, stdout: USAGE + "\n", stderr: "" };
  if (command !== "issue list") return usage(command ? `unknown command: ${command}` : "missing command");

  try {
    const pr = values.pr === undefined ? undefined : await prFromQuasiKey(values.pr, env);
    const options = { pr, all: values.all };
    const issues = listIssues(env.paths.databaseFile, options);
    const width = Math.max(MIN_WIDTH, Math.min(env.columns || MAX_WIDTH, MAX_WIDTH));
    const output = values.json ? JSON.stringify(issues, null, 2) : formatIssues(issues, options, width);
    return { code: 0, stdout: output + "\n", stderr: "" };
  } catch (error) {
    return { code: 1, stdout: "", stderr: `review-buddy: ${(error as Error).message}\n` };
  }
}
