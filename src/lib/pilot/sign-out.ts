import { announcePilotSessionChange, requestWorkspaceNavigation } from "./navigation-events";

export type SignOutScope = "this-device" | "every-device";
export type SignOutResult =
  | { kind: "signed-out" }
  /** An open screen holds work that would be lost, so nothing was sent. */
  | { kind: "refused"; message: string }
  /** `sessionEnded`: the server no longer knows this sign-in, so the page should ask who is signed in again. */
  | { kind: "failed"; message: string; sessionEnded: boolean };

const REFUSED = "This screen has work that isn't saved, so you're still signed in. Save it or clear it, then sign out.";
const FAILED: Record<SignOutScope, string> = {
  "this-device": "Sign-out didn't work, so you're still signed in on this device. Check the connection and try again.",
  "every-device": "We couldn't confirm that every device is signed out. You're still signed in on this one. Try again.",
};
const ENDED = "Your sign-in here had already ended, so your other devices weren't signed out. Sign in again, then try once more.";

const running = new Map<SignOutScope, Promise<SignOutResult>>();

/**
 * The one way out of the pilot. Open screens are asked first and may refuse. A second press while the
 * first is running shares its answer. Every other screen and tab is told only
 * after the server confirms, and the page is then loaded fresh at /login so nothing of this person stays in memory.
 */
export function signOutOfPilot(scope: SignOutScope = "this-device"): Promise<SignOutResult> {
  const already = running.get(scope);
  if (already) return already;
  const attempt = send(scope).finally(() => running.delete(scope));
  running.set(scope, attempt);
  return attempt;
}

async function send(scope: SignOutScope): Promise<SignOutResult> {
  if (!requestWorkspaceNavigation("sign-out")) return { kind: "refused", message: REFUSED };
  let status = 0;
  try {
    const url = scope === "every-device" ? "/api/pilot/session?scope=everywhere" : "/api/pilot/session";
    status = (await fetch(url, { method: "DELETE", cache: "no-store", redirect: "error" })).status;
  } catch { /* No answer counts as still signed in. */ }
  if (status === 401 && scope === "every-device") return { kind: "failed", message: ENDED, sessionEnded: true };
  // Exactly the server's own acknowledgement: a network's sign-in page can also answer 200.
  if (status !== 204) return { kind: "failed", message: FAILED[scope], sessionEnded: false };
  announcePilotSessionChange();
  // eslint-disable-next-line @next/next/no-location-assign-relative-destination -- /login is a document-only entrance, and a full load clears this person from memory.
  window.location.assign("/login");
  return { kind: "signed-out" };
}
