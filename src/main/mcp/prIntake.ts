import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { createServer, request } from "node:http";
import { join } from "node:path";
import { z } from "zod";
import { parsePrInput, prKey } from "../../shared/prInput";
import { log } from "../log";
import type { IssueResponseResult, PrRef } from "../../shared/types";
import type { ReviewService } from "../reviewService";
import { isServiceRunning, serviceReady } from "../reviewServiceLock";
import { commandResultSchema, commandSchema, runServiceCommand } from "./serviceCommands";
import type { CommandResult, ServiceCommand } from "./serviceCommands";

const RESPOND = "/respond-to-issue";
const COMMAND = "/command";
const MAX_PR_LENGTH = 2048;
export const MAX_RESPONSE_MESSAGE_CHARS = 4000;
const MAX_BODY_BYTES = 64 * 1024;
const endpointSchema = z.object({ socketPath: z.string(), token: z.uuid() });
const responseRequestSchema = z.strictObject({
  pr: z.string(),
  issueId: z.int().positive(),
  message: z.string().trim().min(1).max(MAX_RESPONSE_MESSAGE_CHARS),
});
const responseResultSchema = z.discriminatedUnion("ok", [
  z.object({ ok: z.literal(true), id: z.number() }),
  z.object({ ok: z.literal(false), error: z.string() }),
]);
type IssueResponseRequest = z.infer<typeof responseRequestSchema>;

/** What the running app or daemon does for MCP and CLI callers. */
export interface IntakeHandlers {
  respondToIssue: (ref: PrRef, issueId: number, message: string) => Promise<IssueResponseResult>;
  runCommand: (command: ServiceCommand) => Promise<CommandResult>;
}

/** Connects the intake to a service. */
export function intakeHandlers(service: ReviewService): IntakeHandlers {
  return {
    respondToIssue: (ref, issueId, message) => service.respondToIssue(ref, issueId, message),
    runCommand: (command) => runServiceCommand(service, command),
  };
}

async function readBody(stream: AsyncIterable<Buffer>): Promise<string> {
  const chunks: Buffer[] = [];
  let bytes = 0;
  for await (const chunk of stream) {
    bytes += chunk.length;
    if (bytes > MAX_BODY_BYTES) throw new Error("Message is too large.");
    chunks.push(chunk);
  }
  return Buffer.concat(chunks, bytes).toString("utf8");
}

function singlePr(input: string): PrRef {
  const parsed = parsePrInput(input, "");
  if (!parsed.ok || parsed.stack || input.length > MAX_PR_LENGTH)
    throw new Error("Specify one PR as owner/repo#123 or a GitHub pull request URL.");
  return parsed.ref;
}

/** The running app owns writes and starts reviews. Its private endpoint file authorizes local MCP requests. */
export async function startPrIntake(
  databaseFile: string,
  { respondToIssue, runCommand }: IntakeHandlers,
): Promise<() => void> {
  // Keep Unix socket names short even when XDG_DATA_HOME or TMPDIR has a long path.
  const directory = process.platform === "win32" ? undefined : mkdtempSync("/tmp/reviewbuddy-mcp-");
  const socketPath = directory
    ? join(directory, "intake.sock")
    : "\\\\.\\pipe\\reviewbuddy-mcp-" + randomUUID();
  const endpointFile = databaseFile + ".mcp";
  const token = randomUUID();
  const server = createServer({ headersTimeout: 5_000, requestTimeout: 5_000 }, async (req, res) => {
    if (req.headers.authorization !== `Bearer ${token}`) {
      res.writeHead(401).end();
      return;
    }
    if (req.method !== "POST" || (req.url !== RESPOND && req.url !== COMMAND)) {
      res.writeHead(404).end();
      return;
    }
    let result: IssueResponseResult | CommandResult;
    try {
      if (req.url === COMMAND) {
        result = await runCommand(commandSchema.parse(JSON.parse(await readBody(req))));
      } else {
        const { pr, issueId, message } = responseRequestSchema.parse(JSON.parse(await readBody(req)));
        result = await respondToIssue(singlePr(pr), issueId, message);
      }
    } catch (error) {
      log.error("app", "request failed", error);
      result = {
        ok: false,
        error:
          req.url === COMMAND
            ? "ReviewBuddy could not do that. See its log."
            : "ReviewBuddy could not take the response.",
      };
    }
    res.writeHead(200, { "Content-Type": "application/json" }).end(JSON.stringify(result));
  });
  const temporary = `${endpointFile}.${randomUUID()}.tmp`;
  try {
    server.listen(socketPath);
    await once(server, "listening");
    writeFileSync(temporary, JSON.stringify({ socketPath, token }), { mode: 0o600, flag: "wx" });
    renameSync(temporary, endpointFile);
  } catch (error) {
    server.close();
    rmSync(temporary, { force: true });
    if (directory) rmSync(directory, { force: true, recursive: true });
    throw error;
  }
  return () => {
    try {
      rmSync(endpointFile, { force: true });
    } catch {
      // An unclean exit also leaves a stale entry, which the next start replaces.
    } finally {
      server.close();
      server.closeAllConnections();
      if (directory) rmSync(directory, { force: true, recursive: true });
    }
  };
}

/** Tracks one PR through the running app or daemon; throws unless `input` names a single PR. */
export async function addPrThroughApp(databaseFile: string, input: string): Promise<CommandResult> {
  // Within the 60 seconds Codex allows a tool call.
  return commandThroughApp(databaseFile, { type: "pr-add", pr: prKey(singlePr(input)) }, 55_000);
}

/**
 * Whether a turn on a PR is running or queued; undefined when no service is there to ask.
 *
 * Ask before reading the database, so a turn that ends in between is not reported as an older reply.
 */
export async function isTurnUnderWay(databaseFile: string, pr: string): Promise<boolean | undefined> {
  // Undefined also covers a service too old to answer.
  if (!(await serviceReady(databaseFile, 3_000))) return undefined;
  const result = await commandThroughApp(databaseFile, { type: "pr-activity", pr }, 10_000);
  if (!result.ok) throw new Error(result.error);
  return !!result.data.working;
}

export async function respondThroughApp(
  databaseFile: string,
  request: IssueResponseRequest,
): Promise<IssueResponseResult> {
  return callApp(databaseFile, RESPOND, JSON.stringify(request), responseResultSchema, {
    action: "respond to an issue",
    retry: "Send the same message again to get its result.",
    timeoutMs: 40_000,
  });
}

/** Has the running app or daemon carry out a command from the CLI or an MCP client. */
export async function commandThroughApp(
  databaseFile: string,
  command: ServiceCommand,
  timeoutMs = 120_000,
): Promise<CommandResult> {
  return callApp(databaseFile, COMMAND, JSON.stringify(command), commandResultSchema, {
    action: "make changes",
    retry: "Check the result before trying again.",
    timeoutMs,
  });
}

/** The running service does not know this request. */
class OtherVersionError extends Error {}

async function callApp<T>(
  databaseFile: string,
  path: string,
  body: string,
  schema: z.ZodType<T>,
  { action, retry, timeoutMs }: { action: string; retry: string; timeoutMs: number },
): Promise<T> {
  await serviceReady(databaseFile, 10_000);
  const signal = AbortSignal.timeout(timeoutMs);
  try {
    const endpoint = endpointSchema.parse(JSON.parse(readFileSync(databaseFile + ".mcp", "utf8")));
    return schema.parse(JSON.parse(await post(endpoint, path, body, signal)));
  } catch (error) {
    if (error instanceof OtherVersionError) throw error;
    const code = (error as NodeJS.ErrnoException).code;
    if (code === "ENOENT" || code === "ECONNREFUSED")
      throw new Error(
        isServiceRunning(databaseFile)
          ? "ReviewBuddy is running but not accepting requests yet. Try again in a moment."
          : `ReviewBuddy is not running. Open ReviewBuddy, or run \`review-buddy start\`, to ${action}.`,
        { cause: error },
      );
    throw new Error(
      (signal.aborted ? "ReviewBuddy timed out. " : "The connection to ReviewBuddy was interrupted. ") +
        retry,
      { cause: error },
    );
  }
}

function post(
  { socketPath, token }: z.infer<typeof endpointSchema>,
  path: string,
  body: string,
  signal: AbortSignal,
): Promise<string> {
  return new Promise((resolve, reject) => {
    const req = request(
      {
        socketPath,
        path,
        method: "POST",
        headers: { Authorization: `Bearer ${token}` },
        agent: false,
        signal,
      },
      (res) => {
        if (res.statusCode === 404)
          reject(new OtherVersionError("A different version of ReviewBuddy is running. Restart it."));
        else if (res.statusCode !== 200) reject(new Error("ReviewBuddy rejected the request."));
        else readBody(res).then(resolve, reject);
      },
    );
    req.once("error", reject);
    req.end(body);
  });
}
