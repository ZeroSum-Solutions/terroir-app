"use client";

import { useEffect, useRef, useState, type FormEvent } from "react";
import { newPasswordProblem, RECOVERY_REFUSALS, type RecoveryRefusal } from "@/app/api/pilot/session/recovery/recovery-messages";
import { NEW_PASSWORD_MIN } from "@/lib/pilot/account-contract";
import { announcePilotSessionChange, askOtherTabsToRecheck } from "@/lib/pilot/navigation-events";
import { FormError, inputClassName, labelClassName, linkClassName, primaryClassName, SubmitButton } from "../auth-ui";
import { postRecovery, readRecovery } from "../recovery-client";
import { takeLinkToken } from "./link-token";

type Step =
  | { name: "checking" }
  | { name: "continue"; tokenHash: string }
  | { name: "password"; email: string }
  | { name: "unread" }
  | { name: "ended"; heading?: string; message: string }
  | { name: "devices" };

const SIGN_IN_AGAIN = "/login?reset_done=1";
const NO_LINK = { name: "ended", heading: "Open the link in your email", message: "This page needs the link from your newest password email. If you used that link already, ask for a new one." } as const;
/** Refusals after which only a new link helps. */
const ENDED: ReadonlySet<RecoveryRefusal> = new Set(["LINK_INVALID", "LINK_REQUIRED"]);
const headingClassName = "font-serif text-heading-sm tracking-tight text-ink outline-none";
const bodyClassName = "mt-xs text-body-sm text-ink-soft";

export function ResetSteps() {
  const [step, setStep] = useState<Step>({ name: "checking" });
  const [checks, setChecks] = useState(0);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string>();
  const inFlight = useRef(false);
  const heading = useRef<HTMLHeadingElement>(null);
  const opened = useRef(step.name);
  /** Read once: the address is clean from then on, also when React runs the effect again. */
  const link = useRef<string | null>(undefined);

  useEffect(() => {
    if (link.current === undefined) link.current = takeLinkToken();
    if (link.current) { setStep({ name: "continue", tokenHash: link.current }); return; }
    let current = true;
    void readRecovery().then((open) => {
      if (!current) return;
      if (!open) setStep({ name: "unread" });
      else setStep(open.ready ? { name: "password", email: open.email } : NO_LINK);
    });
    return () => { current = false; };
  }, [checks]);

  // A link pasted into this page changes only the fragment, so the page does not load again.
  useEffect(() => {
    const pasted = () => {
      const tokenHash = takeLinkToken();
      if (!tokenHash) return;
      link.current = tokenHash;
      setError(undefined);
      setStep({ name: "continue", tokenHash });
    };
    window.addEventListener("hashchange", pasted);
    return () => window.removeEventListener("hashchange", pasted);
  }, []);

  // A new step replaces the control that had focus, so focus moves to what it says.
  useEffect(() => {
    if (opened.current === step.name) return;
    opened.current = step.name;
    heading.current?.focus();
  }, [step.name]);

  function checkAgain() {
    setStep({ name: "checking" });
    setChecks((count) => count + 1);
  }

  async function run(work: () => Promise<RecoveryRefusal | null>) {
    if (inFlight.current) return;
    inFlight.current = true;
    setPending(true);
    setError(undefined);
    const refusal = await work();
    inFlight.current = false;
    setPending(false);
    if (!refusal) return;
    if (ENDED.has(refusal)) setStep({ name: "ended", message: RECOVERY_REFUSALS[refusal].message });
    else setError(RECOVERY_REFUSALS[refusal].message);
  }

  function openLink(event: FormEvent<HTMLFormElement>, token: string) {
    event.preventDefault();
    void run(async () => {
      const answer = await postRecovery("/verify", { tokenHash: token });
      if (!answer.ok) return answer.code;
      if (answer.body.ready !== true) return "UNAVAILABLE";
      setStep({ name: "password", email: typeof answer.body.email === "string" ? answer.body.email : "" });
      return null;
    });
  }

  function savePassword(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const values = new FormData(form);
    const password = String(values.get("password") ?? "");
    const confirm = String(values.get("confirm") ?? "");
    void run(async () => {
      const problem = newPasswordProblem(password, confirm);
      if (problem) return problem;
      const answer = await postRecovery("/password", { password, confirm }, "PASSWORD_UNCONFIRMED");
      form.reset();
      if (!answer.ok || answer.body.changed !== true) {
        const refusal = answer.ok ? "PASSWORD_UNCONFIRMED" : answer.code;
        // The change may have been made and this browser signed out, so other tabs ask the server.
        if (refusal === "PASSWORD_UNCONFIRMED") askOtherTabsToRecheck();
        return refusal;
      }
      // Other open windows of this browser still show the session that just ended.
      announcePilotSessionChange();
      // Sign-in is served as a document only; the proxy refuses a router fetch for it.
      // eslint-disable-next-line @next/next/no-location-assign-relative-destination
      if (answer.body.signedOut === true) window.location.assign(SIGN_IN_AGAIN);
      else setStep({ name: "devices" });
      return null;
    });
  }

  if (step.name === "checking") {
    return (
      <>
        <h1 ref={heading} tabIndex={-1} className={headingClassName}>Set a new password</h1>
        <p role="status" className={bodyClassName}>Checking for an open reset…</p>
      </>
    );
  }

  if (step.name === "continue") {
    return (
      <>
        <h1 ref={heading} tabIndex={-1} className={headingClassName}>Set a new password</h1>
        <p className={bodyClassName}>Continue to choose a new password. The link works once, so finish on this device.</p>
        <form action="/login/reset" method="post" onSubmit={(event) => openLink(event, step.tokenHash)} aria-busy={pending} className="mt-lg flex flex-col gap-md">
          {error && <FormError id="reset-error">{error}</FormError>}
          <SubmitButton pending={pending} pendingLabel="Checking the link…">Continue</SubmitButton>
        </form>
      </>
    );
  }

  if (step.name === "password") {
    const describedBy = error ? "reset-hint reset-error" : "reset-hint";
    return (
      <>
        <h1 ref={heading} tabIndex={-1} className={headingClassName}>Choose a new password</h1>
        <p className={bodyClassName}>
          {step.email ? <>For <span className="font-medium text-ink [overflow-wrap:anywhere]">{step.email}</span>. </> : null}
          Saving it signs this account out everywhere.
        </p>
        <form action="/login/reset" method="post" onSubmit={savePassword} aria-busy={pending} className="mt-lg flex flex-col gap-md">
          {/* Tells a password manager which account the new password belongs to. */}
          <input type="text" name="username" autoComplete="username" value={step.email} readOnly hidden />
          <div className="flex flex-col gap-xs">
            <label htmlFor="reset-password" className={labelClassName}>New password</label>
            <input id="reset-password" type="password" name="password" autoComplete="new-password" required minLength={NEW_PASSWORD_MIN} maxLength={256}
              autoCapitalize="none" autoCorrect="off" spellCheck={false} aria-describedby={describedBy} className={inputClassName} />
            <p id="reset-hint" className="text-body-sm text-ink-soft">At least {NEW_PASSWORD_MIN} characters.</p>
          </div>
          <div className="flex flex-col gap-xs">
            <label htmlFor="reset-confirm" className={labelClassName}>New password again</label>
            <input id="reset-confirm" type="password" name="confirm" autoComplete="new-password" required maxLength={256}
              autoCapitalize="none" autoCorrect="off" spellCheck={false} aria-describedby={error ? "reset-error" : undefined} className={inputClassName} />
          </div>
          {error && <FormError id="reset-error">{error}</FormError>}
          <SubmitButton pending={pending} pendingLabel="Saving…">Save password</SubmitButton>
        </form>
        <div className="mt-lg border-t border-rule pt-md">
          <a href="/login" className={linkClassName}>Back to sign in</a>
        </div>
      </>
    );
  }

  if (step.name === "unread") {
    return (
      <>
        <h1 ref={heading} tabIndex={-1} className={headingClassName}>We couldn&apos;t check your reset</h1>
        <p className={bodyClassName}>It may still be open in this browser. Check your connection, then try again.</p>
        <button type="button" onClick={checkAgain} className={`mt-lg w-full ${primaryClassName}`}>Try again</button>
        <a href="/login/forgot" className={`mt-sm ${linkClassName}`}>Ask for a new link</a>
      </>
    );
  }

  if (step.name === "devices") {
    return (
      <>
        <h1 ref={heading} tabIndex={-1} className={headingClassName}>Your password is changed</h1>
        <p className={bodyClassName}>We couldn&apos;t confirm that other devices were signed out. Sign out on any shared device yourself.</p>
        <a href={SIGN_IN_AGAIN} className={`mt-lg ${primaryClassName}`}>Sign in</a>
      </>
    );
  }

  return (
    <>
      <h1 ref={heading} tabIndex={-1} className={headingClassName}>{step.heading ?? "You need a new link"}</h1>
      <p className={bodyClassName}>{step.message}</p>
      <a href="/login/forgot" className={`mt-lg ${primaryClassName}`}>Ask for a new link</a>
      <a href="/login" className={`mt-sm ${linkClassName}`}>Back to sign in</a>
    </>
  );
}
