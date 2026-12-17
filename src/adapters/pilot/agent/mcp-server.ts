import { McpServer } from "@modelcontextprotocol/server";

import type { AgentAppClient } from "./app-client";
import { READ_COMMANDS, type AgentResult } from "./read-commands";
import { runReadCommand } from "./run-command";

export const SERVER_INSTRUCTIONS = [
  "Terroir read-only tools for one restaurant's wine inventory, signed in as an agent viewer.",
  "Start with workspaces_list to get businessId and venueId, then pass both to stock_list or catalog_list.",
  "These tools cannot receive, count, move or sell stock, and they never return costs.",
].join(" ");

export function toolResult(result: AgentResult) {
  const structured = { ...result } as Record<string, unknown>;
  return {
    content: [{ type: "text" as const, text: JSON.stringify(result) }],
    structuredContent: structured,
    isError: result.kind === "error",
  };
}

/** One MCP tool per read command, each annotated read-only and closed-world. */
export function createTerroirMcpServer(client: () => AgentAppClient, version: string) {
  const server = new McpServer({ name: "terroir", version }, { instructions: SERVER_INSTRUCTIONS });
  for (const command of READ_COMMANDS) {
    server.registerTool(command.name, {
      title: command.title,
      description: command.description,
      inputSchema: command.input,
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    }, async (input: unknown) => {
      let app: AgentAppClient;
      try { app = client(); } catch (error) {
        return toolResult({ kind: "error", status: 500,
          message: error instanceof Error ? error.message : "Agent credentials are unavailable." });
      }
      return toolResult(await runReadCommand(command, input, app));
    });
  }
  return server;
}
