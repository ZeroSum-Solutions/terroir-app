import type { CorrectionState } from "@/domains/pilot/receiving/correction-recovery";
import type { ReceivingScope } from "@/domains/pilot/receiving/review-draft";

type Entry = { /** What the person entered. */ next: CorrectionState; /** What the device held then, to notice a change made in another window. */ stored: CorrectionState | null };
/**
 * A correction this device could not save, held above the panel. The panel leaves the screen while access is checked, such
 * as after a switch to another tab, and what was typed must not go with it. It lives as long as this page and answers only
 * the person and venue it was typed for.
 */
export type UnsavedCorrection = { keep: (entry: Entry) => void; clear: () => void; read: (scope: ReceivingScope) => Entry | null; waiting: () => boolean };

export function unsavedCorrection(): UnsavedCorrection {
  let held: Entry | null = null;
  return {
    keep: (entry) => { held = entry; },
    clear: () => { held = null; },
    read: (scope) => held && held.next.scope.actorUserId === scope.actorUserId && held.next.scope.businessId === scope.businessId && held.next.scope.venueId === scope.venueId ? held : null,
    waiting: () => held !== null,
  };
}
