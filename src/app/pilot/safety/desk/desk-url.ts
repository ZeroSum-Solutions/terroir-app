import type { ReportedItem } from "@/domains/pilot/safety/port";

/** The addresses of the desk. Apart from its words, because the report button stands on many pages. */
export const DESK = "/pilot/safety/desk";
/** The two lists. A case keeps the one it was opened from in its address, for the way back. */
export type DeskState = "open" | "decided";
export const deskUrl = (state: DeskState) => (state === "open" ? DESK : `${DESK}?state=${state}`);
export const caseUrl = ({ kind, id }: ReportedItem, from: DeskState) => `${DESK}?${new URLSearchParams({ kind, id, ...(from === "open" ? {} : { state: from }) })}`;
/** What else one person wrote. */
export const personUrl = (memberId: string, from: DeskState) => `${DESK}?${new URLSearchParams({ person: memberId, ...(from === "open" ? {} : { state: from }) })}`;
