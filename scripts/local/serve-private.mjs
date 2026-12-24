// `bash scripts/local/serve-private.sh --origin=https://<name>.ts.net[:port]`
//
// Builds this checkout and serves it in production mode on loopback, against the
// verified local stack, for a private HTTPS front (`tailscale serve`) that the
// operator sets up. Private demo model: see docs/runbooks (TERROIR_PRIVATE_DEMO_MODEL=deepseek,
// DEEPSEEK_API_KEY, TERROIR_DEMO_VENUES, TERROIR_DEMO_LEDGER) and set them on this command only. The app itself never listens beyond 127.0.0.1, and its own
// origin check then accepts exactly the address people open. Synthetic data only.
import { spawn, spawnSync } from "node:child_process";
import { realpathSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { assertCleanProcessEnvironment } from "./candidate-target.mjs";
import { appEnvironment, probeAppPort, verifiedCandidateStatus, withoutDemoVariables } from "./dev-local.mjs";

const TAILNET_NAME = /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+ts\.net$/u;
const MODULE_PATH = fileURLToPath(import.meta.url.split("?")[0]);
/** Its own port, so the development app on 3140 can run at the same time. */
export const PRIVATE_PORT = 3145;

/** The one flag: an HTTPS origin on a tailnet name, with no path, query or credentials. */
export function parsePrivateOrigin(args) {
  const match = args.length === 1 ? /^--origin=(.+)$/u.exec(args[0]) : null;
  let url = null;
  try { url = match ? new URL(match[1]) : null; } catch { url = null; }
  if (!url || url.protocol !== "https:" || !TAILNET_NAME.test(url.hostname) || url.port === "0" || url.origin !== match[1]) {
    throw new Error("REFUSING: pass only --origin=https://<name>.ts.net[:port], a private tailnet origin.");
  }
  return url.origin;
}

export async function servePrivate({ args = process.argv.slice(2), probe = probeAppPort } = {}) {
  assertCleanProcessEnvironment({ allowPrivateDemo: true });
  const origin = parsePrivateOrigin(args);
  const status = verifiedCandidateStatus();
  await probe(PRIVATE_PORT, "127.0.0.1");
  // `tailscale serve` overwrites this header, and nothing else can reach the loopback port from outside.
  const env = { ...appEnvironment(status, origin), TERROIR_CLIENT_ADDRESS_HEADER: "x-forwarded-for" };
  // The origin is fixed at build time, so every start builds for the origin it serves.
  // The build never sees the demo key, venues or ledger: only the running server does.
  // The status checks before it ran with the same variables removed (see dev-local.mjs).
  const buildEnv = withoutDemoVariables(env);
  const build = spawnSync("pnpm", ["exec", "next", "build"], { stdio: "inherit", env: buildEnv });
  if (build.status !== 0) throw new Error("The production build failed; nothing was started.");
  const child = spawn("pnpm", ["exec", "next", "start", "--hostname", "127.0.0.1", "--port", String(PRIVATE_PORT)], { stdio: "inherit", env });
  for (const signal of ["SIGINT", "SIGTERM"]) process.on(signal, () => child.kill(signal));
  child.on("error", () => { process.exitCode = 1; });
  child.on("exit", (code) => { process.exitCode = code ?? 1; });
}

if (process.argv[1] && realpathSync(process.argv[1]) === MODULE_PATH) {
  try { await servePrivate(); } catch (error) { console.error(error.message); process.exitCode = 1; }
}
