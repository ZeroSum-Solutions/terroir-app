import { announcePilotSessionChange, askOtherTabsToRecheck, isPilotVisibilityCheck, requestPilotVisibilityCheck } from "./navigation-events";

/**
 * Whose page this is: the account the server last named, kept through a mere return to the tab and dropped on a real
 * session change. Sign-out sends it, so the server can refuse to act on anyone else.
 */
let confirmed: string | null = null;
let sessions = 0;
/** Account checks, numbered in the order they were started. */
let checks = 0;
/** The latest started of those that were answered. */
let answered = 0;
const onKnown = new Set<(check: number) => void>();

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

export const startCheck = (): number => ++checks;
export const checksStarted = (): number => checks;
/** Notes an answer, unless a check started after it was answered first and this one says something else: it is out of date. */
export function isOvertaken(check: number, accountId: string | null): boolean {
  if (check < answered && (accountId === null || accountId !== confirmed)) return true;
  answered = Math.max(answered, check);
  return false;
}
/** Calls `listener` when a page that knew no one learns who is here, with the number of the check that told. */
export function onAccountKnown(listener: (check: number) => void): () => void {
  onKnown.add(listener);
  return () => { onKnown.delete(listener); };
}

/**
 * Records who the server says is here. Someone else than before is a session change, however it was noticed: this page
 * and every other tab are told so, their screens start over and ask again, and the answer is false. Only a page that
 * had confirmed someone tells, and telling makes it forget them, so tabs never keep telling each other.
 */
export function confirmAccount(accountId: string, check = startCheck()): boolean {
  if (confirmed !== null && confirmed !== accountId) {
    announcePilotSessionChange();
    return false;
  }
  const known = confirmed !== null;
  confirmed = accountId;
  if (!known) for (const listener of onKnown) listener(check);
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
