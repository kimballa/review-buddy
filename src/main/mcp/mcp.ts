import { parseArgs } from "node:util";
import { homedir } from "node:os";
import { resolveAppPaths } from "../paths";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { createMcpServer } from "./mcpServer";

const { values } = parseArgs({
  options: { database: { type: "string" } },
});
const server = createMcpServer(values.database ?? resolveAppPaths(process.env, homedir()).databaseFile);
void server.connect(new StdioServerTransport());
