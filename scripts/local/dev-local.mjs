import { execFileSync, spawn } from "node:child_process";
import { createServer } from "node:net";
import { randomBytes } from "node:crypto";
import { realpathSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { CANDIDATE, PRIVATE_DEMO_VARIABLES, assertCandidateApiUrl, assertCandidateDbUrl, assertCleanProcessEnvironment } from "./candidate-target.mjs";

const MODULE_PATH = fileURLToPath(import.meta.url.split("?")[0]);

/** Refuses unless nothing else holds the candidate app port, so Next never picks another one. */
export function probeAppPort(port, host) {
  return new Promise((resolve, reject) => {
    const server = createServer();
    server.once("error", reject);
    server.listen(port, host, () => server.close(resolve));
  });
}

/** The environment for a helper CLI: the private demo's key, venues and ledger path are not its business. */
export function withoutDemoVariables(env = process.env) {
  return Object.fromEntries(Object.entries(env).filter(([name]) => !PRIVATE_DEMO_VARIABLES.includes(name)));
}

function readCommandJson(command, args) {
  try {
    return JSON.parse(execFileSync(command, args, { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"], env: withoutDemoVariables() }));
  } catch {
    // execFileSync errors retain stdout, which for status includes local keys.
    throw new Error(`Candidate ${command} status unavailable or malformed; output redacted.`);
  }
}

/**
 * Proves the running stack is the candidate one (API, database, containers and
 * their loopback-only bindings) and returns its keys. Throws before anything starts.
 */
export function verifiedCandidateStatus() {
  const status = readCommandJson("supabase", ["status", "-o", "json"]);
  if (!status || typeof status !== "object") throw new Error("Candidate status is missing.");
  assertCandidateApiUrl(status.API_URL);
  assertCandidateDbUrl(status.DB_URL);
  for (const key of ["PUBLISHABLE_KEY", "SERVICE_ROLE_KEY"]) {
    if (typeof status[key] !== "string" || !status[key]) throw new Error(`Candidate status missing ${key}.`);
  }
  const networkName = "terroir-rebuild-local-loopback";
  const network = readCommandJson("docker", ["network", "inspect", networkName])?.[0];
  if (typeof network?.Id !== "string" || !network.Id || network.Driver !== "bridge" ||
      network.Options?.["com.docker.network.bridge.host_binding_ipv4"] !== "127.0.0.1") {
    throw new Error("Candidate network identity/binding is unverified.");
  }
  for (const [name, port, hostPort] of [
    [`supabase_db_${CANDIDATE.project}`, "5432/tcp", "58322"],
    [CANDIDATE.kong, "8000/tcp", "58321"],
  ]) {
    const container = readCommandJson("docker", ["inspect", name])?.[0];
    const bindings = container?.NetworkSettings?.Ports?.[port];
    const allBindings = Object.values(container?.NetworkSettings?.Ports ?? {}).flatMap(value => value ?? []);
    if (container?.Config?.Labels?.["com.supabase.cli.project"] !== CANDIDATE.project ||
        !container?.State?.Running ||
        container?.NetworkSettings?.Networks?.[networkName]?.NetworkID !== network.Id ||
        !Array.isArray(bindings) || bindings.length === 0 ||
        !bindings.every(binding => binding.HostPort === hostPort) ||
        !allBindings.every(binding => ["127.0.0.1", "::1"].includes(binding.HostIp))) {
      throw new Error("Candidate API/database container identity/network/port is unverified.");
    }
  }
  return status;
}

/** The app's runtime variables for one public origin on the verified stack. */
export function appEnvironment(status, origin) {
  return {
    ...process.env,
    NEXT_PUBLIC_SUPABASE_URL: CANDIDATE.api,
    NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: status.PUBLISHABLE_KEY,
    SUPABASE_SERVICE_ROLE_KEY: status.SERVICE_ROLE_KEY,
    NEXT_PUBLIC_APP_URL: origin,
    ACTIVE_RESTAURANT_COOKIE_SECRET: randomBytes(32).toString("hex"),
  };
}

/**
 * Called only through dev-local.sh's clean environment wrapper, which runs this
 * module as its entry. `probe` exists so a node:test harness can reach the launch
 * while another process holds the real port; the port, host and launch arguments
 * stay fixed whatever probe is passed.
 */
export async function runDevLocal({ argv = process.argv, probe = probeAppPort } = {}) {
  assertCleanProcessEnvironment();
  if (argv.length !== 2) throw new Error("Candidate app port/host overrides are disabled.");
  const status = verifiedCandidateStatus();
  await probe(3140, "127.0.0.1");
  console.log(`dev-local: ${CANDIDATE.app} using ${CANDIDATE.project} (${CANDIDATE.api})`);
  const child = spawn("pnpm", ["exec", "next", "dev", "--hostname", "127.0.0.1", "--port", "3140"], {
    stdio: "inherit",
    env: appEnvironment(status, CANDIDATE.app),
  });
  for (const signal of ["SIGINT", "SIGTERM"]) process.on(signal, () => child.kill(signal));
  child.on("error", () => { process.exitCode = 1; });
  child.on("exit", (code) => { process.exitCode = code ?? 1; });
}

if (process.argv[1] && realpathSync(process.argv[1]) === MODULE_PATH) await runDevLocal();
