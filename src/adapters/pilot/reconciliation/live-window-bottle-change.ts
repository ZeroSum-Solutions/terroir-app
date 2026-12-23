import { z } from "zod";

import type { PhysicalEventRow } from "./live-window-schemas";

/**
 * What one service event did to a bottle's place in stock. The stock replay, the coverage check
 * and the used-up check all read events through this, so they cannot disagree about one.
 */
export type BottleChange = {
  /** Change in sealed packages at the event's own place. */
  sealed: -1 | 0 | 1;
  wasOpen: boolean;
  isOpen: boolean;
};

const OPENED: BottleChange = { sealed: -1, wasOpen: false, isOpen: true };
const OPEN_ENDED: BottleChange = { sealed: 0, wasOpen: true, isOpen: false };
const SEALED_ENDED: BottleChange = { sealed: -1, wasOpen: false, isOpen: false };
const SEALED_BACK: BottleChange = { sealed: 1, wasOpen: false, isOpen: false };
const OPEN_BACK: BottleChange = { sealed: 0, wasOpen: false, isOpen: true };

const state = z.object({ status: z.enum(["sealed", "open", "closed"]) });
const statusOf = (value: unknown) => state.safeParse(value).data?.status;

/**
 * Null when the event leaves the bottle where it was, as an ordinary pour or its undo does.
 * `unclear` when a disposal or its undo does not say what it did. The rules are those of
 * `pilot_commit_write_off`: a write-off ends a sealed or open bottle, a pour of a sealed bottle
 * sells it whole, and only an undo of one of those starts from a closed bottle.
 */
export function bottleChange(row: PhysicalEventRow): BottleChange | "unclear" | null {
  if (row.event_kind === "open") return OPENED;
  if (row.event_kind === "close") return OPEN_ENDED;
  const before = statusOf(row.before_state);
  const after = statusOf(row.after_state);
  if (row.event_kind === "write_off" || (row.event_kind === "pour" && before === "sealed")) {
    if (after !== "closed") return "unclear";
    return before === "sealed" ? SEALED_ENDED : before === "open" ? OPEN_ENDED : "unclear";
  }
  if (row.event_kind === "undo" && before === "closed") {
    return after === "sealed" ? SEALED_BACK : after === "open" ? OPEN_BACK : "unclear";
  }
  return null;
}

/** Whether an undo puts back exactly what `original` took: the same bottle, in the state it was in. */
export function takesBack(change: BottleChange, undo: PhysicalEventRow, original: PhysicalEventRow | undefined): boolean {
  if (!original || original.bottle_id !== undo.bottle_id || original.lot_id !== undo.lot_id) return false;
  if (original.event_kind !== "write_off" && original.event_kind !== "pour") return false;
  const ended = bottleChange(original);
  return ended !== null && ended !== "unclear" && ended.sealed + change.sealed === 0 && ended.wasOpen === change.isOpen;
}
