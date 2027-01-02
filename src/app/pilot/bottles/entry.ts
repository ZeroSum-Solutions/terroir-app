import type { LaneEntry } from "../shell/lane-entry";

/** The list of bottles is the collection page, which works today. One bottle's history is `/pilot/bottles?id=`, and `/pilot/bottles` has those that left. */
export const entry: LaneEntry = { path: "/pilot/collection", label: "Bottles", ready: true, also: ["/pilot/bottles"] };
