import type { WorkspaceContext } from "@/domains/personas/workspace-context";

/**
 * Where a signed-in account with no business workspace is sent from the
 * workspace home. Null until the setup page exists and is registered in
 * src/lib/pilot/route-policy.ts; then set it to "/pilot/setup".
 */
export const NO_BUSINESS_DESTINATION: string | null = null;

/** The single decision the shell makes on the workspace home: stay, or go to setup. */
export function homeRedirect(pathname: string, contexts: readonly WorkspaceContext[]): string | null {
  if (pathname !== "/pilot" || NO_BUSINESS_DESTINATION === null) return null;
  return contexts.some((context) => context.kind === "business") ? null : NO_BUSINESS_DESTINATION;
}
