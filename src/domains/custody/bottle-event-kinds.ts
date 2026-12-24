/** What can happen to one bottle. On its own, without imports, so the command line can read it too. */
export const BOTTLE_EVENT_KINDS = ["open", "pour", "waste", "close", "undo", "count", "move", "write_off"] as const;
