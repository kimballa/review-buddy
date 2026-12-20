import { homedir } from "node:os";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { resolveAppPaths } from "./paths";
import { createMcpServer } from "./mcpServer";

const server = createMcpServer(resolveAppPaths(process.env, homedir()).databaseFile);
void server.connect(new StdioServerTransport());
