import type { MouseEvent } from "react";
import { requestWorkspaceNavigation } from "@/lib/pilot/navigation-events";

/**
 * Route owners can refuse a transition while they still hold unsaved work. A click that opens another tab leaves
 * nothing behind, so it is never asked about and never stopped. `onAllowed` runs only for a plain click that was let through.
 */
export function guarded(href: string, { onAllowed }: { onAllowed?: () => void } = {}) {
  return (event: MouseEvent<HTMLAnchorElement>) => {
    if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey || event.button !== 0) return;
    if (requestWorkspaceNavigation(href)) onAllowed?.(); else event.preventDefault();
  };
}
