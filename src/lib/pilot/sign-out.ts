import type { AuthErrorCode } from "@/lib/auth/redirects";
import { announcePilotSessionChange, isPilotVisibilityCheck, requestWorkspaceNavigation } from "./navigation-events";

export type SignOutScope = "this-device" | "every-device";
export type SignOutResult =
  | { kind: "signed-out" }
  /** An open screen holds work that would be lost, so nothing was sent. */
  | { kind: "refused"; message: string }
  /** `sessionEnded`: the server no longer knows this sign-in, so the page should ask who is signed in again. */
  | { kind: "failed"; message: string; sessionEnded: boolean };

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
const SOMEONE_ELSE = "The sign-in on this device changed, so nothing more was signed out.";
/** The sign-in page shows this one's words: leaving here must not hide that the wider sign-out is unconfirmed. */
const OTHERS_UNCONFIRMED = "other_devices_unconfirmed" satisfies AuthErrorCode;

const attempts = new Map<SignOutScope, Promise<SignOutResult>>();
const listeners = new Set<() => void>();
const tell = () => { for (const listener of listeners) listener(); };

/** For a screen that must hold its own sign-out buttons while another part of the page is signing out. */
export const isSigningOut = (): boolean => attempts.size > 0;
export function onSigningOutChange(listener: () => void): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

/**
 * The one way out of the pilot. Open screens are asked first and may refuse. Only one request runs at a time: the same
 * press again shares its answer, and a press for the other scope waits for it. Every other screen and tab is told only
 * after the server confirms, and the page is then loaded fresh at /login so nothing of this person stays in memory.
 */
export function signOutOfPilot(scope: SignOutScope = "this-device"): Promise<SignOutResult> {
  const already = attempts.get(scope);
  if (already) return already;
  const running = attempts.get(scope === "this-device" ? "every-device" : "this-device");
  const attempt = (running ? sendAfter(running, scope) : send(scope)).finally(() => { attempts.delete(scope); tell(); });
  attempts.set(scope, attempt);
  tell();
  return attempt;
}

async function sendAfter(running: Promise<SignOutResult>, scope: SignOutScope): Promise<SignOutResult> {
  let someoneElse = false;
  const changed = (event: Event) => { if (!isPilotVisibilityCheck(event)) someoneElse = true; };
  window.addEventListener("terroir:session-changed", changed);
  const first = await running.finally(() => window.removeEventListener("terroir:session-changed", changed));
  if (first.kind === "signed-out") {
    // This device is out either way, but its own sign-out can't be widened afterwards.
    return scope === "this-device" ? first : { kind: "failed", message: ENDED, sessionEnded: true };
  }
  // The press was the earlier person's: it must not sign out whoever is here now.
  if (someoneElse) return { kind: "failed", message: SOMEONE_ELSE, sessionEnded: false };
  return send(scope, first.kind === "failed");
}

async function send(scope: SignOutScope, widerFailed = false): Promise<SignOutResult> {
  if (!requestWorkspaceNavigation("sign-out")) return { kind: "refused", message: REFUSED };
  let status = 0;
  try {
    const url = scope === "every-device" ? "/api/pilot/session?scope=everywhere" : "/api/pilot/session";
    status = (await fetch(url, { method: "DELETE", cache: "no-store", redirect: "error" })).status;
  } catch { /* No answer: never counted as signed out. */ }
  if (status === 401 && scope === "every-device") return { kind: "failed", message: ENDED, sessionEnded: true };
  // Exactly the server's own acknowledgement: a network's sign-in page can also answer 200.
  if (status !== 204) {
    const answered = status === 400 || status === 403 || status === 503;
    return { kind: "failed", message: (answered ? FAILED : UNCONFIRMED)[scope], sessionEnded: false };
  }
  const othersUnconfirmed = scope === "this-device" && (widerFailed || attempts.has("every-device"));
  announcePilotSessionChange();
  // A document navigation: /login is a document-only entrance, and a full load clears this person from memory.
  window.location.assign(othersUnconfirmed ? `/login?error=${OTHERS_UNCONFIRMED}` : "/login");
  return { kind: "signed-out" };
}
