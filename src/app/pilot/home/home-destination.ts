import type { WorkspaceContext } from "@/domains/personas/workspace-context";

/** Where a signed-in account that can open nothing yet is sent from the workspace home. */
export const NO_WORKSPACE_DESTINATION = "/pilot/setup";

/** The single decision the shell makes on the workspace home: stay, or go to setup. */
export function homeRedirect(pathname: string, contexts: readonly WorkspaceContext[]): string | null {
  return pathname === "/pilot" && contexts.length === 0 ? NO_WORKSPACE_DESTINATION : null;
}
