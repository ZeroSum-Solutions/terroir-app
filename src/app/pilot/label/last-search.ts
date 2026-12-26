import type { LabelFound } from "@/domains/pilot/label/port";
import { isPilotVisibilityCheck } from "@/lib/pilot/navigation-events";

/**
 * The list from which a wine was last opened in this tab, so that Back leads to it again and nobody has to take the photo twice. It
 * is kept only when a wine is opened: an answer that comes late, when somebody else may be here by then, can't get in.
 * It is for the one who opened the wine, a visitor being null, and goes when the sign-in changes. It is never in an address or in
 * storage, where the next person could find it.
 */
type Left = {
  accountId: string | null; found: LabelFound;
  /** How far down the page the wine was opened. Null once somebody was brought back there. */
  place: number | null;
  /** The number that this step of the browser's history was given. */
  step: number;
};
let last: Left | null = null;
let steps = 0;

if (typeof window !== "undefined") {
  window.addEventListener("terroir:session-changed", (event) => { if (!isPilotVisibilityCheck(event)) dropSearch(); });
}

export function keepSearch(accountId: string | null, found: LabelFound): void {
  last = { accountId, found, place: window.scrollY, step: steps += 1 };
  window.history.replaceState({ ...window.history.state, labelStep: last.step }, "");
}
export function dropSearch(): void {
  last = null;
}
/** The server has said who is here. What anybody else looked for is gone from now on, for whoever comes later too. */
export function dropSearchOfOthers(accountId: string | null): void {
  if (last?.accountId !== accountId) dropSearch();
}
export function lastSearch(accountId: string | null): LabelFound | null {
  return last?.accountId === accountId ? last.found : null;
}
/** The place to go back to, once, after Back. Null for somebody who comes to the page anew: that starts at the top, with the field. */
export function takePlace(): number | null {
  if (!last || window.history.state?.labelStep !== last.step) return null;
  const { place } = last;
  last = { ...last, place: null };
  return place;
}
