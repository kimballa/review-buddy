import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { createServer, request } from "node:http";
import { join } from "node:path";
import { z } from "zod";
import { parsePrInput, prKey } from "../../shared/prInput";
import type { AddPrResult, PrRef } from "../../shared/types";

const ENDPOINT = "/add-pr";
const MAX_PR_LENGTH = 2048;
const MAX_RESPONSE_BYTES = 64 * 1024;
const endpointSchema = z.object({ socketPath: z.string(), token: z.uuid() });
const resultSchema = z.discriminatedUnion("ok", [
  z.object({ ok: z.literal(true), key: z.string(), alreadyTracked: z.literal(true).optional() }),
  z.object({ ok: z.literal(false), error: z.string() }),
]);

function singlePr(input: string): PrRef {
  const parsed = parsePrInput(input, "");
  if (!parsed.ok || parsed.stack || input.length > MAX_PR_LENGTH)
    throw new Error("Specify one PR as owner/repo#123 or a GitHub pull request URL.");
  return parsed.ref;
}

/** The running app owns writes and starts reviews. Its private endpoint file authorizes local MCP requests. */
export async function startPrIntake(
  databaseFile: string,
  trackPr: (ref: PrRef) => Promise<AddPrResult>,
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
    if (req.method !== "POST" || !req.url?.startsWith(ENDPOINT + "?")) {
      res.writeHead(404).end();
      return;
    }
    let result: AddPrResult;
    try {
      const query = new URLSearchParams(req.url.slice(ENDPOINT.length + 1));
      result = await trackPr(singlePr(query.get("pr") ?? ""));
    } catch {
      result = { ok: false, error: "ReviewBuddy could not add the PR." };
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

export async function addPrThroughApp(databaseFile: string, input: string): Promise<AddPrResult> {
  const pr = prKey(singlePr(input));
  const signal = AbortSignal.timeout(60_000);
  try {
    const endpoint = endpointSchema.parse(JSON.parse(readFileSync(databaseFile + ".mcp", "utf8")));
    return await requestAddPr(endpoint, pr, signal);
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === "ENOENT" || code === "ECONNREFUSED")
      throw new Error("Open ReviewBuddy with this database to add a PR.", { cause: error });
    throw new Error(
      signal.aborted
        ? "ReviewBuddy timed out while adding the PR. Check the queue or retry."
        : "The connection to ReviewBuddy was interrupted. Check the queue or retry.",
      { cause: error },
    );
  }
}

function requestAddPr(
  { socketPath, token }: z.infer<typeof endpointSchema>,
  pr: string,
  signal: AbortSignal,
): Promise<AddPrResult> {
  return new Promise((resolve, reject) => {
    const req = request(
      {
        socketPath,
        path: `${ENDPOINT}?pr=${encodeURIComponent(pr)}`,
        method: "POST",
        headers: { Authorization: `Bearer ${token}` },
        agent: false,
        signal,
      },
      async (res) => {
        try {
          if (res.statusCode !== 200) throw new Error("ReviewBuddy rejected the request.");
          const chunks: Buffer[] = [];
          let bytes = 0;
          for await (const chunk of res) {
            bytes += chunk.length;
            if (bytes > MAX_RESPONSE_BYTES) throw new Error("ReviewBuddy response is too large.");
            chunks.push(chunk);
          }
          resolve(resultSchema.parse(JSON.parse(Buffer.concat(chunks, bytes).toString("utf8"))));
        } catch (error) {
          reject(error);
        }
      },
    );
    req.once("error", reject);
    req.end();
  });
}
