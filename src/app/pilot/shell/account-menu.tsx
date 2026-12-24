"use client";

import Link from "next/link";
import { LogOut, UserRound } from "lucide-react";
import { useEffect, useState, type MouseEvent } from "react";
import { workspaceHref, type WorkspaceContext } from "@/domains/personas/workspace-context";
import { isPilotVisibilityCheck } from "@/lib/pilot/navigation-events";
import { isSigningOut, signOutOfPilot } from "@/lib/pilot/sign-out";
import { clearSetupStorage, useAnswerGuard } from "../setup/setup-api";
import { workspaceNames } from "./venue-switcher";
import { useSignedInAccount, type AccountState } from "../account/use-signed-in-account";

const ACCOUNT_PATH = "/pilot/account";

/** Keeps the chosen venue in the address, so the tabs still point at it from the account page. */
export function accountHref(current: WorkspaceContext | null): string {
  return current ? workspaceHref(ACCOUNT_PATH, current) : ACCOUNT_PATH;
}

function whoText(state: AccountState): string {
  if (state.kind === "ready") return state.account.email ?? "An account without an email address";
  if (state.kind === "loading") return "Checking…";
  return state.kind === "signed-out" ? "This sign-in has ended" : "Can't show this right now";
}

/**
 * Signing out from the menu. The shell holds this, not the menu: the menu closes, or drops out, while the request runs,
 * and a failure must still be said.
 */
export function useMenuSignOut(pathname: string, signedOut: boolean) {
  const [leaving, setLeaving] = useState(false);
  // `lasting` stays through the one session change it is about: it tells the person here now why nothing happened.
  const [problem, setProblem] = useState<{ text: string; lasting: boolean } | null>(null);
  const [shownOn, setShownOn] = useState(pathname);
  const answerGuard = useAnswerGuard();
  // What was said about one screen isn't true of the next, or once nobody is signed in.
  if (shownOn !== pathname) { setShownOn(pathname); setProblem(null); }
  if (signedOut && problem !== null) setProblem(null);

  useEffect(() => {
    // Someone else may be here now: the request and the message were not theirs.
    const changed = (event: Event) => {
      if (isPilotVisibilityCheck(event)) return;
      setLeaving(false);
      setProblem((said) => said?.lasting ? { ...said, lasting: false } : null);
      // Signing out takes setup typing with it. The same person signing in again keeps theirs.
      if (isSigningOut()) clearSetupStorage();
    };
    window.addEventListener("terroir:session-changed", changed);
    return () => window.removeEventListener("terroir:session-changed", changed);
  }, []);

  async function signOut() {
    if (leaving) return;
    setLeaving(true);
    setProblem(null);
    const samePerson = answerGuard();
    const result = await signOutOfPilot();
    if (result.kind === "signed-out") return;
    const lasting = result.kind === "failed" && result.someoneElse === true;
    // The busy button may be the next person's own by now.
    if (samePerson()) setLeaving(false);
    else if (!lasting) return;
    // Once the change it is about has happened, the next one takes the message with it.
    setProblem({ text: result.message, lasting: lasting && samePerson() });
  }
  return { leaving, problem: problem?.text ?? null, signOut: () => void signOut() };
}

/**
 * The foot of the settings menu for anyone signed in, with or without a venue. Sign out never waits for the email: a
 * person must be able to leave a shared tablet when that read fails.
 */
export function AccountMenu({ current, pathname, leaving, onSignOut, onFollow }: {
  current: WorkspaceContext | null;
  pathname: string;
  leaving: boolean;
  onSignOut: () => void;
  /** Asks open screens before leaving, as every other shell link does. */
  onFollow: (href: string) => (event: MouseEvent<HTMLAnchorElement>) => void;
}) {
  const { state } = useSignedInAccount();
  const href = accountHref(current);
  const names = current ? workspaceNames(current) : null;

  return (
    <section aria-label="Account">
      {/* The phone bar may cut a long name. The sidebar shows it whole. */}
      {names ? <div className="shell-current">
        <p className="shell-section-label">Working in</p>
        <p className="px-sm pb-sm text-body-sm text-ink wrap-anywhere">{names.name} · {names.detail}</p>
      </div> : null}
      <p className="shell-section-label">Signed in as</p>
      <p data-testid="signed-in-email" className="px-sm pb-3xs text-body-sm text-ink wrap-anywhere">{whoText(state)}</p>
      <div className="shell-settings-links">
        <Link href={href} onClick={onFollow(href)} aria-current={pathname === ACCOUNT_PATH ? "page" : undefined} className="focus-ring">
          <UserRound size={20} strokeWidth={1.75} aria-hidden="true" /><span>Account</span>
        </Link>
        {/* aria-disabled keeps focus here while the request runs, so the menu does not close over the answer. */}
        <button type="button" onClick={onSignOut} aria-disabled={leaving || undefined} aria-busy={leaving || undefined} className="focus-ring">
          <LogOut size={20} strokeWidth={1.75} aria-hidden="true" /><span>{leaving ? "Signing out…" : "Sign out"}</span>
        </button>
      </div>
    </section>
  );
}
