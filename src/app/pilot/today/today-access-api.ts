import { workspacesSchema, type WorkspaceContext } from "@/domains/personas/workspace-context";
import { readFetch } from "@/lib/pilot/read-fetch";
import type { VenueSelection } from "./today-api";

export type VenueCapabilities = WorkspaceContext["capabilities"];

/**
 * What this person may do at one venue, read from the same workspace list the navigation uses.
 * Null when it can't be read: the caller then leaves every decision to the server.
 */
export async function loadVenueCapabilities(scope: VenueSelection, signal?: AbortSignal): Promise<VenueCapabilities | null> {
  try {
    const response = await readFetch("/api/pilot/workspaces", { cache: "no-store", signal });
    if (!response.ok) return null;
    const parsed = workspacesSchema.safeParse(await response.json().catch(() => null));
    if (!parsed.success) return null;
    const match = parsed.data.contexts.find((context) => context.kind === "business"
      && context.tenantId.toLowerCase() === scope.businessId.toLowerCase()
      && context.venueId.toLowerCase() === scope.venueId.toLowerCase());
    return match?.capabilities ?? null;
  } catch {
    return null;
  }
}
