import { parseArgs } from "node:util";

import { StdioServerTransport } from "@modelcontextprotocol/server/stdio";

import { createAgentAppClient, type AgentAppClient } from "./app-client";
import { readAgentCredentials } from "./credentials-file";
import { createTerroirMcpServer } from "./mcp-server";
import { findReadCommand, READ_COMMANDS } from "./read-commands";
import { runReadCommand } from "./run-command";

export const AGENT_CLI_VERSION = "0.2.0";
const STRICT_POSITIVE_INT = /^[1-9][0-9]*$/;

export type CliIo = {
  stdout: (chunk: string) => void;
  stderr: (chunk: string) => void;
};

const DEFAULT_IO: CliIo = {
  stdout: (chunk) => { process.stdout.write(chunk); },
  stderr: (chunk) => { process.stderr.write(chunk); },
};

function defaultLazyClient(): () => AgentAppClient {
  let client: AgentAppClient | undefined;
  return () => (client ??= createAgentAppClient(readAgentCredentials()));
}

/** Parses CLI flags strictly so hex/scientific/empty values never slip through. */
export function parseCliInput(args: string[]): Record<string, unknown> {
  const { values } = parseArgs({
    args,
    strict: true,
    allowPositionals: false,
    options: {
      businessId: { type: "string" },
      venueId: { type: "string" },
      limit: { type: "string" },
      cursor: { type: "string" },
      query: { type: "string" },
      placeId: { type: "string" },
      packageId: { type: "string" },
      afterBottleId: { type: "string" },
      bottleId: { type: "string" },
    },
  });
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(values)) {
    if (value === undefined) continue;
    if (key === "limit") {
      if (!STRICT_POSITIVE_INT.test(value)) {
        throw new Error("--limit must be a positive base-10 integer.");
      }
      out[key] = Number(value);
    } else {
      out[key] = value;
    }
  }
  return out;
}

async function serveMcp(clientFactory: () => AgentAppClient): Promise<void> {
  const server = createTerroirMcpServer(clientFactory, AGENT_CLI_VERSION);
  await server.connect(new StdioServerTransport());
  for (const signal of ["SIGTERM", "SIGINT"] as const) {
    process.once(signal, () => {
      void server.close().catch(() => undefined).finally(() => process.exit(0));
    });
  }
}

export async function runAgentCli(
  argv: string[],
  options: { clientFactory?: () => AgentAppClient; io?: CliIo } = {},
): Promise<number> {
  const io = options.io ?? DEFAULT_IO;
  const clientFactory = options.clientFactory ?? defaultLazyClient();
  const [name, ...rest] = argv;

  if (name === "mcp") {
    if (rest.length > 0) {
      io.stderr("Unexpected arguments for mcp. Run \"pnpm agent mcp\" with no extra flags.\n");
      return 2;
    }
    await serveMcp(clientFactory);
    return 0;
  }

  if (name === undefined || name === "commands" || name === "--help") {
    if (rest.length > 0) {
      io.stderr(`Unexpected arguments for ${name ?? "help"}.\n`);
      return 2;
    }
    for (const command of READ_COMMANDS) io.stdout(`${command.name}\t${command.description}\n`);
    return name === undefined ? 2 : 0;
  }

  const command = findReadCommand(name);
  if (!command) {
    io.stderr(`Unknown command: ${name}. Run "commands" for the list.\n`);
    return 2;
  }

  let input: Record<string, unknown>;
  try {
    input = parseCliInput(rest);
  } catch (error) {
    io.stderr(`${error instanceof Error ? error.message : "Invalid options"}\n`);
    return 2;
  }

  const result = await runReadCommand(command, input, clientFactory);
  io.stdout(`${JSON.stringify(result, null, 2)}\n`);
  return result.kind === "error" ? 1 : 0;
}
