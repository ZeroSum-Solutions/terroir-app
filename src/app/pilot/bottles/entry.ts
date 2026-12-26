import type { LaneEntry } from "../shell/lane-entry";

/** The list of bottles is the collection page, which works today. One bottle's history is `/pilot/bottles?id=`, and the bottles that left and a copy of all of them are `/pilot/bottles`. */
export const entry: LaneEntry = { path: "/pilot/collection", label: "Bottles", ready: false, also: ["/pilot/bottles"] };
