"use client";

import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { PressButton } from "@/components/terroir-ui/press-button";
import { isSigningOut, onSigningOutChange, signOutOfPilot, type SignOutScope } from "@/lib/pilot/sign-out";
import { ACCESS_LINGERS } from "@/lib/pilot/account-contract";
import { CARD, useAnswerGuard } from "../setup/setup-api";

/**
 * Signing out here, or on every device after one more yes. The wider one is offered only while the page knows which
 * account it is for. A failure says plainly that the person is still signed in.
 */
export function SignOutPanel({ accountKnown, onSessionEnded, onSomeoneElse }: {
  accountKnown: boolean;
  onSessionEnded: (message: string) => void;
  onSomeoneElse: (message: string | null) => void;
}) {
  const [busy, setBusy] = useState<SignOutScope | null>(null);
  // The menu may be signing this device out, and that can't be widened once it is sent.
  const underway = useSyncExternalStore(onSigningOutChange, isSigningOut, () => false);
  const held = underway && busy === null;
  const [asking, setAsking] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const confirm = useRef<HTMLDivElement>(null);
  const open = useRef<HTMLButtonElement>(null);
  const returning = useRef(false);
  const answerGuard = useAnswerGuard();

  // Focus follows the question in, and goes back to the button that asked it.
  useEffect(() => {
    if (asking) confirm.current?.focus();
    else if (returning.current) { returning.current = false; open.current?.focus(); }
  }, [asking]);

  async function leave(scope: SignOutScope) {
    if (busy || held) return;
    setBusy(scope);
    setProblem(null);
    onSomeoneElse(null);
    const samePerson = answerGuard();
    const result = await signOutOfPilot(scope);
    // Signed out: stay busy until /login replaces the page.
    if (result.kind === "signed-out") return;
    if (result.kind === "failed" && result.someoneElse) { onSomeoneElse(result.message); if (samePerson()) setBusy(null); return; }
    // Someone else is signed in now, and this answer is not about them.
    if (!samePerson()) return;
    setBusy(null);
    if (result.kind === "failed" && result.sessionEnded) onSessionEnded(result.message);
    else setProblem(result.message);
  }

  return (
    <section aria-labelledby="account-sign-out" className={CARD}>
      <h2 id="account-sign-out" className="font-serif text-subheading">Sign out</h2>
      <p className="mt-xs text-control text-ink-soft">On a shared tablet, sign out when you finish so the next person&apos;s work isn&apos;t saved under your name.</p>
      {problem ? <p role="alert" className="mt-md rounded-md border border-risk-ink/30 bg-risk-wash px-sm py-xs text-control text-risk-ink">{problem}</p> : null}
      {asking && accountKnown ? (
        <div ref={confirm} tabIndex={-1} role="group" aria-labelledby="account-everywhere" className="mt-md grid gap-sm rounded-card border border-rule p-md focus-ring">
          <p id="account-everywhere" className="text-control">Sign out on every device? That includes this one, and anywhere else you&apos;re signed in. {ACCESS_LINGERS}</p>
          <div className="flex flex-wrap gap-sm">
            <PressButton tone="danger" busy={busy === "every-device"} disabled={held} onClick={() => void leave("every-device")}>{busy ? "Signing out…" : "Yes, sign out everywhere"}</PressButton>
            <PressButton disabled={busy !== null || held} onClick={() => { returning.current = true; setProblem(null); setAsking(false); }}>Stay signed in</PressButton>
          </div>
        </div>
      ) : (
        <div className="mt-md flex flex-wrap gap-sm">
          <PressButton busy={busy === "this-device"} disabled={held} onClick={() => void leave("this-device")}>{busy ? "Signing out…" : "Sign out on this device"}</PressButton>
          {accountKnown ? <PressButton ref={open} disabled={busy !== null || held} onClick={() => { setProblem(null); setAsking(true); }}>Sign out on every device</PressButton> : null}
        </div>
      )}
    </section>
  );
}
