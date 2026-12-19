import { assertCandidateApiUrl, isCandidateApiUrl } from "../../scripts/local/candidate-target.mjs";
import { assertStillVerified, assertVerifiedLiveEnvironment } from "../../scripts/local/live-verification.mjs";

// The one entry every privileged (service-role) live suite calls before it builds a
// client. Two checks, both required:
//  1. the URL is the candidate API (a loopback host name alone is not enough: other
//     projects run on this machine);
//  2. the run is a verified run: `pnpm verify:phase` holds the stack lock, issued the
//     marker this process was handed, and the project's two containers are still the
//     ones it inspected on the verified cluster.
// Without both it throws, so a suite handed a service-role key any other way refuses
// at load instead of writing.

/** Kept as a compatibility export for the existing privileged test contracts. */
export function isLoopbackDbUrl(rawUrl: string): boolean {
  return isCandidateApiUrl(rawUrl);
}

/** Injection points for the contract tests; suites call with none. */
export type LiveDbTargetOptions = {
  env?: Record<string, string | undefined>;
  alive?: (pid: number) => boolean;
  started?: (pid: number) => string | null;
  inspect?: (name: string) => unknown;
};

const NO_VERIFIED_RUN =
  "Live-database suites refuse to run outside a verified run. These suites hold a service-role key " +
  "and can delete tenant data, so they need the stack lock, its verification marker and the verified " +
  "cluster and containers that only `pnpm verify:phase` provides.";

export function assertLiveDbTargetIsLocal(rawUrl: string, options: LiveDbTargetOptions = {}): void {
  try {
    assertCandidateApiUrl(rawUrl);
  } catch {
    throw new Error(
      "Live-database suites refuse a non-candidate Supabase target. " +
        "These suites hold a service-role key and can delete tenant data. " +
        "Set NEXT_PUBLIC_SUPABASE_URL to the verified candidate API on 58321; " +
        "never use another local stack or a hosted project.",
    );
  }
  const env = options.env ?? process.env;
  const alive = { ...(options.alive ? { alive: options.alive } : {}), ...(options.started ? { started: options.started } : {}) };
  let record: { nonce: string; systemIdentifier: string; apiUrl?: string } | false;
  try {
    record = assertVerifiedLiveEnvironment(env, alive);
  } catch (error) {
    throw new Error(`${NO_VERIFIED_RUN} ${(error as Error).message}`);
  }
  if (!record) throw new Error(`${NO_VERIFIED_RUN} No verification marker was handed to this process.`);
  if (record.apiUrl !== rawUrl) {
    throw new Error(`${NO_VERIFIED_RUN} NEXT_PUBLIC_SUPABASE_URL is not the API the runner verified.`);
  }
  try {
    assertStillVerified(env, record, { ...alive, containers: true, ...(options.inspect ? { inspect: options.inspect } : {}) });
  } catch (error) {
    throw new Error(`${NO_VERIFIED_RUN} ${(error as Error).message}`);
  }
}
