import type { AvailabilityReadState } from "@/domains/custody/availability";
import type { VenueAbility } from "../venue-access";
import { RECORDING_OFF_KEPT } from "./write-off-words";

export type MarkConditions = { ability: VenueAbility["state"]; readState: AvailabilityReadState; editorConflict: boolean; storageBlocked: boolean; recordingOff: boolean; operationBlocked: boolean;
  otherPending: boolean; placementOpen: boolean };

/** What keeps anything about a recorded pour from being changed now, and what to press. Leaving it as an ordinary pour needs no more than this. */
export function leaveBlocker(now: Pick<MarkConditions, "recordingOff" | "readState" | "editorConflict" | "storageBlocked">): string | null {
  if (now.recordingOff) return RECORDING_OFF_KEPT;
  if (now.readState === "refreshing") return "Stock is reloading. You can mark it or leave it in a moment.";
  if (now.readState === "stale") return "Stock couldn’t refresh. Press “Refresh stock” above, then mark it or leave it.";
  if (now.editorConflict) return "Entries changed in another window. Press “Load the other window’s entries” below, then mark it or leave it.";
  return now.storageBlocked ? "This device can’t save entries right now. Use the button below the bottles to try again, then mark it or leave it." : null;
}
/** What is holding up marking a recorded pour, and what to press. Null when it can be sent now. The button and the words both come from this. */
export function markBlocker(now: MarkConditions): string | null {
  const first = leaveBlocker(now);
  if (first) return first;
  if (now.ability === "denied") return "Marking it needs Service access. Ask someone who has it, or leave it as an ordinary pour.";
  if (now.ability === "checking") return "Your access is being checked. You can mark it once that’s done.";
  if (now.ability === "unavailable") return "Your access couldn’t be checked. Try that again above, then mark it.";
  if (now.operationBlocked) return "This page can’t send anything until it is reloaded. Reload it, then mark it.";
  if (now.otherPending) return "Settle the last entry above first, then mark it.";
  return now.placementOpen ? "A place change is still open under “Places and moving bottles”. Finish or clear it, then mark it." : null;
}
