import { execFileSync, spawn } from "node:child_process";
import { createServer } from "node:net";
import { randomBytes } from "node:crypto";
import { CANDIDATE, assertCandidateApiUrl, assertCandidateDbUrl, assertCleanProcessEnvironment } from "./candidate-target.mjs";

// Called only through dev-local.sh's clean environment wrapper.
assertCleanProcessEnvironment();
if (process.argv.length !== 2) throw new Error("Candidate app port/host overrides are disabled.");
function readCommandJson(command, args) {
  try {
    return JSON.parse(execFileSync(command, args, { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }));
  } catch {
    // execFileSync errors retain stdout, which for status includes local keys.
    throw new Error(`Candidate ${command} status unavailable or malformed; output redacted.`);
  }
}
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
await new Promise((resolve, reject) => {
  const server = createServer();
  server.once("error", reject);
  server.listen(3140, "127.0.0.1", () => server.close(resolve));
});
console.log(`dev-local: ${CANDIDATE.app} using ${CANDIDATE.project} (${CANDIDATE.api})`);
const child = spawn("pnpm", ["exec", "next", "dev", "--hostname", "127.0.0.1", "--port", "3140"], {
  stdio: "inherit",
  env: {
    ...process.env,
    NEXT_PUBLIC_SUPABASE_URL: CANDIDATE.api,
    NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: status.PUBLISHABLE_KEY,
    SUPABASE_SERVICE_ROLE_KEY: status.SERVICE_ROLE_KEY,
    NEXT_PUBLIC_APP_URL: CANDIDATE.app,
    ACTIVE_RESTAURANT_COOKIE_SECRET: randomBytes(32).toString("hex"),
  },
});
for (const signal of ["SIGINT", "SIGTERM"]) process.on(signal, () => child.kill(signal));
child.on("error", () => { process.exitCode = 1; });
child.on("exit", (code) => { process.exitCode = code ?? 1; });
