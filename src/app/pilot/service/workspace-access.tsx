"use client";

import { createContext, useCallback, useContext } from "react";

export function createWorkspaceAccess(owner: object) {
  let generation = 0, active = false;
  return { owner, get generation() { return generation; },
    invalidate() { active = false; generation++; },
    grant(value: boolean) { active = value; },
    current(expected: number) { return active && generation === expected; } };
}
export const WorkspaceAccessContext = createContext<{ access: ReturnType<typeof createWorkspaceAccess>; generation: number; allowed: boolean; hidden?: boolean; parentCurrent?: () => boolean; parentAllowed?: boolean } | null>(null);

/** A place beside the screen, outside the part an access check hides, for a way out that must stay reachable while the rest is hidden. */
export const OutsideSlotContext = createContext<HTMLElement | null>(null);

/** For what the screen shows: false while access is being checked, so a control that would do nothing isn't offered. */
export function useWorkspaceAllowed(): boolean {
  const lease = useContext(WorkspaceAccessContext);
  return !lease || lease.allowed && lease.parentAllowed !== false;
}

/** True while the whole screen is hidden for an access check. Nothing on it may be named elsewhere until that ends. */
export function useWorkspaceHidden(): boolean {
  return useContext(WorkspaceAccessContext)?.hidden === true;
}

/** A captured callback never regains permission after a revalidation boundary. */
export function useWorkspaceAccess(): () => boolean {
  const lease = useContext(WorkspaceAccessContext);
  const access = lease?.access, generation = lease?.generation, allowed = lease?.allowed, parentCurrent = lease?.parentCurrent;
  return useCallback(() => (!access || allowed === true && generation !== undefined && access.current(generation)) && (!parentCurrent || parentCurrent()), [access, generation, allowed, parentCurrent]);
}
