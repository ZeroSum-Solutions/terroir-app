import type { LaneEntry } from "../shell/lane-entry";

/** Not in the navigation yet: from here one opens other people, and Block and Report wait for the Safety route. */
export const entry: LaneEntry = { path: "/pilot/people/me", label: "Profile", ready: false, also: ["/pilot/people"] };
