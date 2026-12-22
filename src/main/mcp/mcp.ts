import { parseArgs } from "node:util";
import { homedir } from "node:os";
import { resolveAppPaths } from "../paths";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { createMcpServer } from "./mcpServer";

const { values } = parseArgs({
  // Older registrations still pass allow-add-pr, which no longer does anything.
  options: { database: { type: "string" }, "allow-add-pr": { type: "boolean" } },
});
const server = createMcpServer(values.database ?? resolveAppPaths(process.env, homedir()).databaseFile);
void server.connect(new StdioServerTransport());
