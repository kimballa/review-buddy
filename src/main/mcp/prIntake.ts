import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { createServer, request } from "node:http";
import { join } from "node:path";
import { z } from "zod";
import { parsePrInput, prKey } from "../../shared/prInput";
import type { AddPrResult, PrRef } from "../../shared/types";

const HOST = "127.0.0.1";
const ENDPOINT = "/add-pr";
const MAX_PR_LENGTH = 2048;
const MAX_RESPONSE_BYTES = 64 * 1024;
const endpointSchema = z.object({ port: z.number().int().min(1).max(65535), token: z.uuid() });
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
  const directory = databaseFile + ".mcp-endpoints";
  const endpointFile = join(directory, `${randomUUID()}.json`);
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
  server.listen(0, HOST);
  await once(server, "listening");
  const port = (server.address() as { port: number }).port;
  const contents = JSON.stringify({ port, token });
  const temporary = endpointFile + ".tmp";
  try {
    mkdirSync(directory, { mode: 0o700, recursive: true });
    writeFileSync(temporary, contents, { mode: 0o600, flag: "wx" });
    renameSync(temporary, endpointFile);
  } catch (error) {
    server.close();
    rmSync(temporary, { force: true });
    throw error;
  }
  return () => {
    try {
      rmSync(endpointFile, { force: true });
    } catch {
      // The MCP client can skip stale entries after the listener closes.
    } finally {
      server.close();
      server.closeAllConnections();
    }
  };
}

export async function addPrThroughApp(databaseFile: string, input: string): Promise<AddPrResult> {
  const pr = prKey(singlePr(input));
  const signal = AbortSignal.timeout(60_000);
  const directory = databaseFile + ".mcp-endpoints";
  let files: string[];
  try {
    files = readdirSync(directory)
      .filter((name) => name.endsWith(".json"))
      .sort();
  } catch {
    files = [];
  }
  for (const file of files) {
    let endpoint: z.infer<typeof endpointSchema>;
    try {
      endpoint = endpointSchema.parse(JSON.parse(readFileSync(join(directory, file), "utf8")));
    } catch {
      continue;
    }
    try {
      const result = await requestAddPr(endpoint, pr, signal);
      if (result) return result;
    } catch {
      throw new Error(
        signal.aborted
          ? "ReviewBuddy timed out while adding the PR. Check the queue or retry."
          : "The connection to ReviewBuddy was interrupted. Check the queue or retry.",
      );
    }
  }
  throw new Error("Open ReviewBuddy with this database to add a PR.");
}

/** Try another listener only when this request was refused before it could add a PR. */
function requestAddPr(
  { port, token }: z.infer<typeof endpointSchema>,
  pr: string,
  signal: AbortSignal,
): Promise<AddPrResult | undefined> {
  return new Promise((resolve, reject) => {
    const req = request(
      {
        hostname: HOST,
        port,
        path: `${ENDPOINT}?pr=${encodeURIComponent(pr)}`,
        method: "POST",
        headers: { Authorization: `Bearer ${token}` },
        agent: false,
        signal,
      },
      async (res) => {
        try {
          if (res.statusCode === 401) {
            res.resume();
            resolve(undefined);
            return;
          }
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
    req.once("error", (error: NodeJS.ErrnoException) => {
      if (error.code === "ECONNREFUSED") resolve(undefined);
      else reject(error);
    });
    req.end();
  });
}
