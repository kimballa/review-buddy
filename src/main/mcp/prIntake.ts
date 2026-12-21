import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { createServer, request, type Server } from "node:http";
import { z } from "zod";
import { parsePrInput, prKey } from "../../shared/prInput";
import type { AddPrResult, PrRef } from "../../shared/types";

const HOST = "127.0.0.1";
const ENDPOINT = "/add-pr";
const MAX_PR_LENGTH = 2048;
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
): Promise<Server> {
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
  server.listen(0, HOST);
  await once(server, "listening");
  const port = (server.address() as { port: number }).port;
  const contents = JSON.stringify({ port, token });
  const temporary = `${endpointFile}.${randomUUID()}.tmp`;
  try {
    writeFileSync(temporary, contents, { mode: 0o600, flag: "wx" });
    renameSync(temporary, endpointFile);
  } catch (error) {
    server.close();
    rmSync(temporary, { force: true });
    throw error;
  }
  server.once("close", () => {
    try {
      if (readFileSync(endpointFile, "utf8") === contents) rmSync(endpointFile);
    } catch {
      // An absent or stale endpoint is replaced on the next startup.
    }
  });
  return server;
}

export async function addPrThroughApp(databaseFile: string, input: string): Promise<AddPrResult> {
  const pr = prKey(singlePr(input));
  const signal = AbortSignal.timeout(60_000);
  try {
    const { port, token } = endpointSchema.parse(JSON.parse(readFileSync(databaseFile + ".mcp", "utf8")));
    const response = await new Promise<string>((resolve, reject) => {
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
            if (res.statusCode !== 200) throw new Error("ReviewBuddy rejected the request.");
            let body = "";
            for await (const chunk of res.setEncoding("utf8")) body += chunk;
            resolve(body);
          } catch (error) {
            reject(error);
          }
        },
      );
      req.once("error", reject);
      req.end();
    });
    return resultSchema.parse(JSON.parse(response));
  } catch {
    throw new Error(
      signal.aborted
        ? "ReviewBuddy timed out while adding the PR. Check the queue or retry."
        : "Open ReviewBuddy with this database to add a PR.",
    );
  }
}
