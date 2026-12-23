import { isPilotVisibilityCheck } from "./navigation-events";

/**
 * Whose page this is: the account the server last named, kept through a mere return to the tab and dropped on a real
 * session change. Sign-out sends it, so the server can refuse to act on anyone else.
 */
let confirmed: string | null = null;
let sessions = 0;

if (typeof window !== "undefined") {
  window.addEventListener("terroir:session-changed", (event) => {
    if (isPilotVisibilityCheck(event)) return;
    confirmed = null;
    sessions += 1;
  });
}

export const confirmedAccountId = (): string | null => confirmed;
/** Grows on every real session change, so an answer can tell whether it is still about the person who asked. */
export const sessionCount = (): number => sessions;

/**
 * Records who the server says is here. Someone else than before is a session change, however it was noticed: this page
 * is told so, every screen starts over and asks again, and the answer is false. Other tabs notice for themselves.
 */
export function confirmAccount(accountId: string): boolean {
  if (confirmed !== null && confirmed !== accountId) {
    window.dispatchEvent(new Event("terroir:session-changed"));
    return false;
  }
  confirmed = accountId;
  return true;
}

/** Has this page ask the server again who is signed in, without telling anyone that the session changed. */
export function recheckAccount(): void {
  window.dispatchEvent(new CustomEvent("terroir:session-changed", { detail: { reason: "visibility" } }));
}
