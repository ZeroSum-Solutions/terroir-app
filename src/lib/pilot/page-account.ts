import { announcePilotSessionChange, askOtherTabsToRecheck, isPilotVisibilityCheck, requestPilotVisibilityCheck } from "./navigation-events";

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
 * and every other tab are told so, their screens start over and ask again, and the answer is false. Only a page that
 * had confirmed someone tells, and telling makes it forget them, so tabs never keep telling each other.
 */
export function confirmAccount(accountId: string): boolean {
  if (confirmed !== null && confirmed !== accountId) {
    announcePilotSessionChange();
    return false;
  }
  confirmed = accountId;
  return true;
}

/** Has this page ask the server again who is signed in, without telling anyone that the session changed. */
export function recheckAccount(): void {
  requestPilotVisibilityCheck();
}

/**
 * The same in every tab, after an answer that came too late. It may have replaced or removed the sign-in all tabs share,
 * and this page may not know yet whose that was, so it can't tell by itself whether anything changed.
 */
export function recheckEveryTab(): void {
  recheckAccount();
  askOtherTabsToRecheck();
}
