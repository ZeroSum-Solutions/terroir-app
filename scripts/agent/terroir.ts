// Terroir agent entry point: one command list, two surfaces.
//
//   pnpm agent commands                       list the read commands
//   pnpm agent workspaces_list                run one command, print JSON
//   pnpm agent stock_list --businessId <id> --venueId <id> [--limit 50]
//   pnpm agent mcp                            stdio MCP server (stdout is protocol only)
//
// It reads the local app on 127.0.0.1:3140 as the agent viewer whose
// credentials file is named by TERROIR_AGENT_CREDENTIALS (default
// ~/.cache/terroir-rebuild/agent-viewer.json, mode 0600).
import { parseArgs } from "node:util";

import { StdioServerTransport } from "@modelcontextprotocol/server/stdio";

import { createAgentAppClient, type AgentAppClient } from "../../src/adapters/pilot/agent/app-client";
import { readAgentCredentials } from "../../src/adapters/pilot/agent/credentials-file";
import { createTerroirMcpServer } from "../../src/adapters/pilot/agent/mcp-server";
import { findReadCommand, READ_COMMANDS } from "../../src/adapters/pilot/agent/read-commands";
import { runReadCommand } from "../../src/adapters/pilot/agent/run-command";

const VERSION = "0.1.0";

function lazyClient(): () => AgentAppClient {
  let client: AgentAppClient | undefined;
  return () => (client ??= createAgentAppClient(readAgentCredentials()));
}

async function serveMcp(): Promise<void> {
  const server = createTerroirMcpServer(lazyClient(), VERSION);
  await server.connect(new StdioServerTransport());
  for (const signal of ["SIGTERM", "SIGINT"] as const) {
    process.on(signal, () => { void server.close().finally(() => process.exit(0)); });
  }
}

function cliInput(args: string[]): Record<string, unknown> {
  const { values } = parseArgs({
    args, strict: true, allowPositionals: false,
    options: {
      businessId: { type: "string" }, venueId: { type: "string" },
      limit: { type: "string" }, cursor: { type: "string" },
    },
  });
  return Object.fromEntries(Object.entries(values)
    .map(([key, value]) => [key, key === "limit" ? Number(value) : value]));
}

async function main(argv: string[]): Promise<number> {
  const [name, ...rest] = argv;
  if (name === "mcp") { await serveMcp(); return 0; }
  if (name === undefined || name === "commands" || name === "--help") {
    for (const command of READ_COMMANDS) process.stdout.write(`${command.name}\t${command.description}\n`);
    return name === undefined ? 2 : 0;
  }
  const command = findReadCommand(name);
  if (!command) { process.stderr.write(`Unknown command: ${name}. Run "commands" for the list.\n`); return 2; }
  let input: Record<string, unknown>;
  try { input = cliInput(rest); } catch (error) {
    process.stderr.write(`${error instanceof Error ? error.message : "Invalid options"}\n`);
    return 2;
  }
  const result = await runReadCommand(command, input, lazyClient()());
  process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
  return result.kind === "error" ? 1 : 0;
}

main(process.argv.slice(2)).then((code) => { if (code !== 0) process.exitCode = code; }, (error: unknown) => {
  process.stderr.write(`${error instanceof Error ? error.message : "Terroir agent failed."}\n`);
  process.exitCode = 1;
});
