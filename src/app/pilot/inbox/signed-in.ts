import { isPilotVisibilityCheck, SIGNED_OUT_EVENT } from "@/lib/pilot/navigation-events";

/**
 * Whether what a person types may be kept in this tab. Once the server says that nobody is signed in, what was kept is gone, and a page
 * that is still there must not write it back for whoever is here next. The same word can be wrong for a moment, so the next answer that
 * is for the person of the page makes it good again.
 */
let endings = 0;
/** How many of those endings an answer has come after. */
let passed = 0;
if (typeof window !== "undefined") {
  window.addEventListener(SIGNED_OUT_EVENT, () => { endings += 1; });
  window.addEventListener("terroir:session-changed", (event) => { if (!isPilotVisibilityCheck(event)) endings += 1; });
}
export const isOver = (): boolean => passed < endings;
/** For a question that goes out now. Its answer says nothing of an ending that comes after it. */
export const endingsNow = (): number => endings;

const listeners = new Set<() => void>();
/** Told as soon as things are kept again, so that a page can keep what was typed meanwhile. */
export function onKeptAgain(listener: () => void): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}
/** The server has named the person of this page, in answer to a question from after so many endings. */
export function keepAgain(after = endings): void {
  if (after <= passed) return;
  passed = after;
  if (!isOver()) for (const listener of listeners) listener();
}
