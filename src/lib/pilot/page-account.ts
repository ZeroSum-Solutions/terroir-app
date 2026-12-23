import { announcePilotSessionChange, askOtherTabsToRecheck, isPilotVisibilityCheck, requestPilotVisibilityCheck } from "./navigation-events";

/**
 * Whose page this is: the account the server last named, kept through a mere return to the tab and dropped on a real
 * session change. Sign-out sends it, so the server can refuse to act on anyone else.
 */
let confirmed: string | null = null;
let sessions = 0;
/** The account named since the last session event, a return to the tab included. Unlike `confirmed`, it is never carried through a check. */
let checked: string | null = null;
let checks = 0;
const listeners = new Set<() => void>();
function setChecked(accountId: string | null) {
  checked = accountId;
  for (const listener of [...listeners]) listener();
}

if (typeof window !== "undefined") {
  window.addEventListener("terroir:session-changed", (event) => {
    checks += 1;
    setChecked(null);
    if (isPilotVisibilityCheck(event)) return;
    confirmed = null;
    sessions += 1;
  });
}

export const confirmedAccountId = (): string | null => confirmed;
/** Who the current check found here, or null until it has. What one person left on the page is shown again only to this account. */
export const checkedAccountId = (): string | null => checked;
/** Calls back whenever `checkedAccountId` changes. Returns how to stop. */
export function onAccountChecked(listener: () => void): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}
/** Which check is running. A read notes it before it asks, so an answer from before a return to the tab doesn't settle the check after it. */
export const accountCheck = (): number => checks;
/** Grows on every real session change, so an answer can tell whether it is still about the person who asked. */
export const sessionCount = (): number => sessions;

/**
 * Records who the server says is here. Someone else than before is a session change, however it was noticed: this page
 * and every other tab are told so, their screens start over and ask again, and the answer is false. Only a page that
 * had confirmed someone tells, and telling makes it forget them, so tabs never keep telling each other.
 */
export function confirmAccount(accountId: string, askedIn = checks): boolean {
  if (confirmed !== null && confirmed !== accountId) {
    announcePilotSessionChange();
    return false;
  }
  confirmed = accountId;
  if (askedIn === checks) setChecked(accountId);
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
