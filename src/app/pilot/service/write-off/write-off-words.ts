import type { CompReason, WriteOffReason } from "@/domains/custody/write-off";
import type { CompStage } from "./entry-state";

export const WRITE_OFF_WORD: Record<WriteOffReason, string> = { broken: "Broken", corked: "Corked", spoiled: "Spoiled", spilled: "Spilled", other: "Other" };
export const COMP_WORD: Record<CompReason, string> = { guest: "Guest", staff: "Staff", tasting: "Tasting", other: "Other" };
export const COMP_FIRST = "The last pour is recorded, but it isn’t settled whether it’s on the house. Finish that on its bottle first.";
export const COMP_DISCARDED = "Cleared. The pour is still in this bottle’s history, so don’t enter it again.";

/** The result of marking a pour. The pour itself is recorded in every one of these. */
export const COMP_HEADING: Record<"confirmed" | "refused" | "waiting", string> = {
  confirmed: "Marked as on the house",
  refused: "The pour is recorded, but this didn’t mark it as on the house",
  waiting: "The pour is recorded. Waiting to confirm it’s on the house",
};
export const COMP_NOTICE: Record<"confirmed" | "uncertain" | "stale" | "conflict", string> = {
  confirmed: "The pour is recorded and marked as on the house.",
  uncertain: "The pour is recorded. We couldn’t confirm it was marked as on the house. Check and send again: it won’t be marked twice.",
  stale: "The pour is recorded, but this didn’t mark it as on the house. It may have been undone, or already marked by someone else. Discard this; don’t enter the pour again.",
  conflict: "The pour is recorded, but this didn’t mark it as on the house: it doesn’t match what is stored. Discard this; don’t enter the pour again.",
};
export const COMP_STATE: Record<Exclude<CompStage, "with-pour">, string> = {
  unsent: "recorded, not marked as on the house", waiting: "recorded, waiting to confirm it’s on the house",
  refused: "recorded, on the house was refused", saved: "recorded, on the house",
};
