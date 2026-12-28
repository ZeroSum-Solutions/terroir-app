import { isPilotVisibilityCheck } from "@/lib/pilot/navigation-events";

/**
 * What somebody typed about a wine when it was refused for something they can answer on another page, such as joining. It is in the
 * form again when they come back, once. It is for that account only and goes when the sign-in changes or has ended. It is never in
 * an address or in storage, where the next person could find it.
 */
export type Draft = ReadonlyMap<string, string>;
let last: { accountId: string; draft: Draft } | null = null;

if (typeof window !== "undefined") {
  window.addEventListener("terroir:session-changed", (event) => { if (!isPilotVisibilityCheck(event)) dropDraft(); });
}

export function keepDraft(accountId: string, draft: Draft): void {
  last = { accountId, draft };
}
export function dropDraft(): void {
  last = null;
}
/** For what the server says about who is here, null for nobody: it may be the first to say so. */
export function dropDraftUnlessOf(accountId: string | null): void {
  if (last?.accountId !== accountId) dropDraft();
}
export function lastDraft(accountId: string): Draft | null {
  return last?.accountId === accountId ? last.draft : null;
}
