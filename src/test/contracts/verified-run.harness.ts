// A verified run without a database, for the guard contracts: the runner's lock and
// marker under a temporary HOME, the live environment a suite is handed, and a fake
// `docker inspect` that answers with the runner's containers until a test swaps one.
import { acquireStackLock } from "../../../scripts/db/lock.mjs";
import { DATA_DIRECTORY, OWNED_ENDPOINTS } from "../../../scripts/db/stack.mjs";
import { VERIFICATION_VARIABLE, issueVerification } from "../../../scripts/local/live-verification.mjs";

export const API = "http://127.0.0.1:58321";
export const DB = "postgresql://postgres:postgres@127.0.0.1:58322/postgres";
export const RUNNER = 424243;
export const CLUSTER = "7400000000000000001";
export const RUNNER_STARTED = "Sat Dec 19 07:00:00 2026";
export const alive = (pid: number) => pid === RUNNER;
export const started = (pid: number) => (pid === RUNNER ? RUNNER_STARTED : null);
export const CONTAINERS = Object.fromEntries(OWNED_ENDPOINTS.map(({ name, volume }) => [
  name, { id: `id-${name}`, startedAt: "t0", ...(volume ? { volume } : {}) },
]));

type Mount = { Type: string; Name?: string; Source?: string; Destination: string };

/** The database container's data mount: the project's volume unless a test passes another. */
export function dataMount(over: Partial<Mount> = {}): Mount[] {
  const volume = OWNED_ENDPOINTS.find((endpoint) => endpoint.volume)!.volume!;
  return [{ Type: "volume", Name: volume, Destination: DATA_DIRECTORY, ...over }];
}

/** The project's data volume as `docker inspect --type volume` shows it; a test may pass another. */
export function projectVolume(over: Record<string, unknown> = {}): Record<string, unknown> {
  const name = OWNED_ENDPOINTS.find((endpoint) => endpoint.volume)!.volume!;
  return { Name: name, Driver: "local", Scope: "local", Options: null, Labels: { "com.supabase.cli.project": "terroir-rebuild-local" }, ...over };
}

export function inspectAs(ids: Record<string, string> = {}, mounts: Mount[] = dataMount(), volume = projectVolume()) {
  return (name: string, kind = "container") => {
    if (kind === "volume") return name === volume.Name ? volume : null;
    const endpoint = OWNED_ENDPOINTS.find((candidate) => candidate.name === name)!;
    return {
      Id: ids[name] ?? `id-${name}`,
      Mounts: endpoint.volume ? mounts : [],
      Config: { Labels: { "com.supabase.cli.project": "terroir-rebuild-local" } },
      State: { Running: true, Paused: false, StartedAt: "t0" },
      NetworkSettings: {
        Networks: { "terroir-rebuild-local-loopback": { NetworkID: "net-1" } },
        Ports: { [endpoint.port]: [{ HostIp: "127.0.0.1", HostPort: endpoint.hostPort }] },
      },
    };
  };
}

export function issueAs(home: string, systemIdentifier = CLUSTER): string {
  return issueVerification({
    home, pid: RUNNER, apiUrl: API, dbUrl: DB, systemIdentifier, networkId: "net-1", containers: CONTAINERS,
    started,
  });
}

/** Takes the runner's lock in `home`, issues its marker and returns the suite's view of it. */
export function verifiedRun(home: string) {
  acquireStackLock({ home, command: "verify:phase test", worktree: "/repo", pid: RUNNER, signals: false });
  const env: Record<string, string> = {
    HOME: home, RUN_PILOT_FRESH_LIVE_TESTS: "1", [VERIFICATION_VARIABLE]: issueAs(home),
    NEXT_PUBLIC_SUPABASE_URL: API,
    FRESH_CANDIDATE_API_URL: API, FRESH_CANDIDATE_DB_URL: DB, FRESH_CANDIDATE_DB_OWNER_ROLE: "postgres",
    FRESH_CANDIDATE_DB_NAME: "postgres", FRESH_CANDIDATE_PUBLISHABLE_KEY: "pk", FRESH_CANDIDATE_SERVICE_ROLE_KEY: "sk",
  };
  const inspect = { current: inspectAs() };
  return { env, inspect, guard: { env, alive, started, inspect: (name: string, kind?: string) => inspect.current(name, kind) } };
}
