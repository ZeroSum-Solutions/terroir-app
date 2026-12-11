import { assertCandidateApiUrl, isCandidateApiUrl } from "../../scripts/local/candidate-target.mjs";

// Kept as a compatibility export for the existing privileged test contracts.
// A loopback hostname alone is insufficient: other projects run on this machine.
export function isLoopbackDbUrl(rawUrl: string): boolean {
  return isCandidateApiUrl(rawUrl);
}

export function assertLiveDbTargetIsLocal(rawUrl: string): void {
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
}
