import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { createTypeSafeJevClient } from "../../src/adapters/llm/typesafe-jev";
import { createJevTools } from "./jev-tools";
import { packetRoot, verifyPacket, vaultKey } from "./packet-runtime.mjs";

async function main() {
  verifyPacket();
  const sdk = pathToFileURL(resolve(packetRoot, "node_modules/@modelcontextprotocol/sdk/dist/esm") + "/").href;
  const { Server } = await import(sdk + "server/index.js");
  const { StdioServerTransport } = await import(sdk + "server/stdio.js");
  const { ListToolsRequestSchema, CallToolRequestSchema } = await import(sdk + "types.js");
  const tools = createJevTools(createTypeSafeJevClient({ token: vaultKey("TYPESAFE_API_KEY", "typesafe_api_key") }));
  const server = new Server({ name: "terroir-jev", version: "2.0.0" }, {
    capabilities: { tools: {} },
    instructions: "Jev is advisory decision support only. Private data export requires informed per-call approval. Use deterministic checks and source evidence for truth; model choices cannot authorize writes, grant access or approve shipping.",
  });
  server.setRequestHandler(ListToolsRequestSchema, async () => ({ tools: tools.tools }));
  server.setRequestHandler(CallToolRequestSchema, async (
    request: { params: { name: string; arguments?: unknown } }, extra: { signal: AbortSignal },
  ) => tools.call(request.params.name, request.params.arguments, extra.signal));
  await server.connect(new StdioServerTransport());
  for (const signal of ["SIGTERM", "SIGINT"]) process.on(signal, () => { void server.close().finally(() => process.exit(0)); });
}
void main().catch(() => { process.stderr.write("JEV MCP unavailable: verify the reviewed packet/runtime and TypeSafe vault entry.\n"); process.exitCode = 1; });
