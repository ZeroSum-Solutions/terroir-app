import type { WorkspaceContext } from "@/domains/personas/workspace-context";

/** Where a signed-in account that can open nothing yet is sent from the workspace home. */
export const NO_WORKSPACE_DESTINATION = "/pilot/setup";
/** A member's account can't create a restaurant. With nothing to open, it has not finished joining. */
export const JOIN = "/pilot/people/join";
const NOTHING_HERE_FOR_A_MEMBER = new Set(["/pilot", "/pilot/start", NO_WORKSPACE_DESTINATION]);

/** The single decision the shell makes for an account that can open nothing: stay, or go to setup or to joining. */
export function homeRedirect(pathname: string, contexts: readonly WorkspaceContext[], member = false): string | null {
  if (contexts.length > 0) return null;
  if (member) return NOTHING_HERE_FOR_A_MEMBER.has(pathname) ? JOIN : null;
  return pathname === "/pilot" ? NO_WORKSPACE_DESTINATION : null;
}
