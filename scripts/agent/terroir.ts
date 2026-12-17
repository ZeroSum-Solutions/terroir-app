// Terroir agent entry point: thin shim over src/adapters/pilot/agent/cli.ts
// so CI typecheck and ESLint cover the CLI implementation.
import { runAgentCli } from "../../src/adapters/pilot/agent/cli";

runAgentCli(process.argv.slice(2)).then((code) => {
  if (code !== 0) process.exitCode = code;
}, (error: unknown) => {
  process.stderr.write(`${error instanceof Error ? error.message : "Terroir agent failed."}\n`);
  process.exitCode = 1;
});
