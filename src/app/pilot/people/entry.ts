import type { LaneEntry } from "../shell/lane-entry";

/** `ready` also puts "Join Terroir" on the signed-out home page. So joining must work first, from the form to the first sign-in. */
export const entry: LaneEntry = { path: "/pilot/people/me", label: "Profile", ready: false, also: ["/pilot/people"] };
