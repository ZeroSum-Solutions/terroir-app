import { McpServer } from "@modelcontextprotocol/server";

import type { AgentAppClient } from "./app-client";
import { READ_COMMANDS, type AgentResult } from "./read-commands";
import { runReadCommand } from "./run-command";

export const SERVER_INSTRUCTIONS = [
  "Terroir read-only tools for one restaurant's wine inventory, signed in as an agent viewer.",
  "Start with workspaces_list to get businessId and venueId, then pass both to every other tool.",
  "stock_list searches and pages through stock; bottles_list takes a packageId from it, and bottle_history takes a bottleId.",
  "In stock_list, add up only rows whose addToTotal is true: sealed group rows repeat bottles the lot rows already count, and closed group rows are finished bottles.",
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
  const server = new McpServer(
    { name: "terroir", version },
    { instructions: SERVER_INSTRUCTIONS, capabilities: { tools: { listChanged: false } } },
  );
  for (const command of READ_COMMANDS) {
    server.registerTool(command.name, {
      title: command.title,
      description: command.description,
      inputSchema: command.input,
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    }, async (input: unknown, ctx?: { mcpReq?: { signal?: AbortSignal } }) =>
      toolResult(await runReadCommand(command, input, client, ctx?.mcpReq?.signal)));
  }
  return server;
}
