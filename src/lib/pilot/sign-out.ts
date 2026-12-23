import type { AuthErrorCode } from "@/lib/auth/redirects";
import { announcePilotSessionChange, isPilotVisibilityCheck, requestWorkspaceNavigation } from "./navigation-events";
import { confirmedAccountId, disputeAccount, recheckAccount, recheckEveryTab, sessionCount } from "./page-account";
import { pauseReads } from "./read-fetch";

export type SignOutScope = "this-device" | "every-device";
export type SignOutResult =
  | { kind: "signed-out" }
  /** An open screen holds work that would be lost, so nothing was sent. */
  | { kind: "refused"; message: string }
  /** `sessionEnded`: the server no longer knows this sign-in, so the page should ask who is signed in again. */
  /** `someoneElse`: the server refused, because another account is signed in than the one this page showed. */
  | { kind: "failed"; message: string; sessionEnded: boolean; someoneElse?: true };

const REFUSED = "This screen has work that isn't saved, so you're still signed in. Save it or clear it, then sign out.";
/** The server answered and ended nothing. */
const FAILED: Record<SignOutScope, string> = {
  "this-device": "Sign-out didn't work, so you're still signed in on this device. Check the connection and try again.",
  "every-device": "We couldn't confirm that every device is signed out. You're still signed in on this one. Try again.",
};
/** No answer of the server's own arrived, so the sign-out may have happened. */
const UNCONFIRMED: Record<SignOutScope, string> = {
  "this-device": "We couldn't confirm the sign-out, so you may still be signed in on this device. Check the connection and try again.",
  "every-device": "We couldn't confirm that every device is signed out, and you may still be signed in on this one. Check the connection and try again.",
};
/** An earlier try whose answer was lost may be what ended it, so this doesn't say the others are still signed in. */
const ENDED = "Your sign-in here has ended, so we couldn't confirm that your other devices are signed out. Sign in again, then try once more.";
/** The session changed under a press. No screen shows this: the person it was about has gone. */
const CHANGED = "The sign-in on this device changed, so nothing more was signed out.";
const SOMEONE_ELSE = "Someone else is signed in on this device now, so nothing was signed out.";
const ACCOUNT_UNKNOWN = "We can't tell which account is signed in right now, so nothing was signed out. Try again in a moment.";
/** The sign-in page shows this one's words: leaving here must not hide that the wider sign-out is unconfirmed. */
const OTHERS_UNCONFIRMED = "other_devices_unconfirmed" satisfies AuthErrorCode;

/** `session` is when it was pressed: a later press after a session change is someone else's and never shares its answer. */
type Attempt = { scope: SignOutScope; session: number; result: Promise<SignOutResult> };
/** In the order they were pressed. Each waits for the same person's one before it, never for someone else's. */
const attempts: Attempt[] = [];
const listeners = new Set<() => void>();
const tell = () => { for (const listener of listeners) listener(); };

export const isSigningOut = (): boolean => attempts.length > 0;
/** For a screen that must hold its own sign-out buttons while another part of the page signs the same person out. */
export const isSigningOutHere = (): boolean => attempts.some((attempt) => attempt.session === sessionCount());
export function onSigningOutChange(listener: () => void): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

/**
 * The one way out of the pilot. Open screens are asked first and may refuse. Only one request per person runs at a time: the
 * same press again shares its answer, and a press for the other scope waits for it. The request names the account this page
 * showed, and the server ends nothing when someone else is signed in. Every other screen and tab is told only after
 * the server confirms, and the page is then loaded fresh at /login so nothing of this person stays in memory.
 */
export function signOutOfPilot(scope: SignOutScope = "this-device"): Promise<SignOutResult> {
  const press = { scope, session: sessionCount(), accountId: confirmedAccountId() };
  const already = attempts.find((attempt) => attempt.scope === scope && attempt.session === press.session);
  if (already) return already.result;
  const running = attempts.findLast((attempt) => attempt.session === press.session);
  const attempt: Attempt = {
    ...press,
    result: (running ? sendAfter(running, press) : send(press)).finally(() => { attempts.splice(attempts.indexOf(attempt), 1); tell(); }),
  };
  attempts.push(attempt);
  tell();
  return attempt.result;
}

type Press = { scope: SignOutScope; session: number; accountId: string | null };

async function sendAfter(running: Attempt, press: Press): Promise<SignOutResult> {
  const first = await running.result;
  if (first.kind === "signed-out") {
    // This device is out either way, but its own sign-out can't be widened afterwards.
    return press.scope === "this-device" ? first : { kind: "failed", message: ENDED, sessionEnded: true };
  }
  // The press was the earlier person's: it must not sign out whoever is here now.
  if (press.session !== sessionCount()) return { kind: "failed", message: CHANGED, sessionEnded: false };
  return send(press, first.kind === "failed");
}

function address({ scope, accountId }: Press): string {
  const query = new URLSearchParams({ ...(scope === "every-device" ? { scope: "everywhere" } : {}), ...(accountId === null ? {} : { account: accountId }) });
  return query.size === 0 ? "/api/pilot/session" : `/api/pilot/session?${query}`;
}

async function send(press: Press, widerFailed = false): Promise<SignOutResult> {
  const { scope } = press;
  // Leaving this device never waits for that read: a person must be able to leave a shared tablet when it fails.
  if (scope === "every-device" && press.accountId === null) return { kind: "failed", message: ACCOUNT_UNKNOWN, sessionEnded: false };
  if (!requestWorkspaceNavigation("sign-out")) return { kind: "refused", message: REFUSED };
  let status = 0;
  const resumeReads = pauseReadsOfThisPerson();
  try {
    status = (await fetch(address(press), { method: "DELETE", cache: "no-store", redirect: "error" })).status;
  } catch { /* No answer: never counted as signed out. */ } finally { resumeReads(); }
  if (press.session !== sessionCount()) {
    // Someone else is here now: no announcement and no new page. The answer may have cleared the cookie all tabs share, so all ask.
    recheckEveryTab();
    return { kind: "failed", message: CHANGED, sessionEnded: false };
  }
  if (status === 409) {
    disputeAccount(press.accountId);
    recheckAccount();
    return { kind: "failed", message: SOMEONE_ELSE, sessionEnded: false, someoneElse: true };
  }
  if (status === 401 && scope === "every-device") return { kind: "failed", message: ENDED, sessionEnded: true };
  // Exactly the server's own acknowledgement: a network's sign-in page can also answer 200.
  if (status !== 204) {
    const answered = status === 400 || status === 403 || status === 503;
    return { kind: "failed", message: (answered ? FAILED : UNCONFIRMED)[scope], sessionEnded: false };
  }
  const othersUnconfirmed = scope === "this-device" && (widerFailed || attempts.some((attempt) => attempt.scope === "every-device" && attempt.session === press.session));
  announcePilotSessionChange();
  // A document navigation: /login is a document-only entrance, and a full load clears this person from memory.
  window.location.assign(othersUnconfirmed ? `/login?error=${OTHERS_UNCONFIRMED}` : "/login");
  return { kind: "signed-out" };
}

/** The next person's reads are never held for an earlier person's request. */
function pauseReadsOfThisPerson(): () => void {
  const resume = pauseReads();
  const changed = (event: Event) => { if (!isPilotVisibilityCheck(event)) end(); };
  const end = () => { window.removeEventListener("terroir:session-changed", changed); resume(); };
  window.addEventListener("terroir:session-changed", changed);
  return end;
}
