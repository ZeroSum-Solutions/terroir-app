"use client";

import Link from "next/link";
import { LogOut, UserRound } from "lucide-react";
import { useState, type MouseEvent } from "react";
import { workspaceHref, type WorkspaceContext } from "@/domains/personas/workspace-context";
import { signOutOfPilot } from "@/lib/pilot/sign-out";
import { useSignedInAccount, type AccountState } from "../account/use-signed-in-account";

const ACCOUNT_PATH = "/pilot/account";

/** Keeps the chosen venue in the address, so the tabs still point at it from the account page. */
export function accountHref(current: WorkspaceContext | null): string {
  if (!current) return ACCOUNT_PATH;
  const scoped = workspaceHref("/pilot/start", current);
  return `${ACCOUNT_PATH}${scoped.slice(scoped.indexOf("?"))}`;
}

function whoText(state: AccountState): string {
  if (state.kind === "ready") return state.account.email ?? "An account without an email address";
  if (state.kind === "loading") return "Checking…";
  return state.kind === "signed-out" ? "This sign-in has ended" : "Can't show this right now";
}

/**
 * The foot of the settings menu for anyone signed in, with or without a venue. Sign out never waits for the email: a
 * person must be able to leave a shared tablet when that read fails.
 */
export function AccountMenu({ current, pathname, onFollow }: {
  current: WorkspaceContext | null;
  pathname: string;
  /** Asks open screens before leaving, as every other shell link does. */
  onFollow: (href: string) => (event: MouseEvent<HTMLAnchorElement>) => void;
}) {
  const { state } = useSignedInAccount();
  const [leaving, setLeaving] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const href = accountHref(current);

  async function signOut() {
    if (leaving) return;
    setLeaving(true);
    setProblem(null);
    const result = await signOutOfPilot();
    // Signed out: stay busy until /login replaces the page.
    if (result.kind === "signed-out") return;
    setLeaving(false);
    setProblem(result.message);
  }

  return (
    <section aria-label="Account">
      <p className="lit-rack-section-label">Signed in as</p>
      <p data-testid="signed-in-email" className="px-sm pb-3xs text-body-sm text-ink wrap-anywhere">{whoText(state)}</p>
      <div className="lit-rack-settings-links">
        <Link href={href} onClick={onFollow(href)} aria-current={pathname === ACCOUNT_PATH ? "page" : undefined} className="focus-ring">
          <UserRound size={20} strokeWidth={1.75} aria-hidden="true" /><span>Account</span>
        </Link>
        {/* aria-disabled keeps focus here while the request runs, so the menu does not close over the answer. */}
        <button type="button" onClick={() => void signOut()} aria-disabled={leaving || undefined} aria-busy={leaving || undefined} className="focus-ring">
          <LogOut size={20} strokeWidth={1.75} aria-hidden="true" /><span>{leaving ? "Signing out…" : "Sign out"}</span>
        </button>
      </div>
      {problem ? <p role="alert" className="mt-xs rounded-md border border-risk-ink/30 bg-risk-wash px-sm py-xs text-body-sm text-risk-ink">{problem}</p> : null}
    </section>
  );
}
