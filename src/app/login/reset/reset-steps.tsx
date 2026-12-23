"use client";

import { useEffect, useRef, useState, type FormEvent } from "react";
import { flushSync } from "react-dom";
import { END_OTHER_SESSIONS, newPasswordProblem, OTHER_SIGN_INS, RECOVERY_REFUSALS, type RecoveryRefusal } from "@/app/api/pilot/session/recovery/recovery-messages";
import { ACCESS_LINGERS, NEW_PASSWORD_MIN } from "@/lib/pilot/account-contract";
import { announcePilotSessionChange, askOtherTabsToRecheck } from "@/lib/pilot/navigation-events";
import { FormError, inputClassName, labelClassName, linkClassName, primaryClassName, SubmitButton } from "../auth-ui";
import { postRecovery } from "../recovery-client";
import { takeLinkToken } from "./link-token";

type Step =
  | { name: "checking" }
  | { name: "password" }
  | { name: "ended"; heading: string; message: string; signIn?: boolean }
  | { name: "done"; signedOut: boolean };

const NO_LINK = { name: "ended", heading: "Open the link in your email", message: "This page needs the link from your newest password email. If you used that link already, ask for a new one." } as const;
/** Refusals that leave the link spent or dead: only a new link helps. The others leave the form to try again. */
const ENDED: ReadonlySet<RecoveryRefusal> = new Set(["LINK_INVALID", "ACCOUNT_BLOCKED", "PASSWORD_WEAK", "PASSWORD_SAME", "PASSWORD_UNCONFIRMED"]);
/** What to do first differs: after these two, signing in may already work, so it comes before a new link. */
const ENDED_HEADING: Partial<Record<RecoveryRefusal, string>> = {
  PASSWORD_SAME: "Sign in with that password", PASSWORD_UNCONFIRMED: "Try signing in", ACCOUNT_BLOCKED: "This account can't be used",
};
const SIGN_IN_FIRST: ReadonlySet<RecoveryRefusal> = new Set(["PASSWORD_SAME", "PASSWORD_UNCONFIRMED", "ACCOUNT_BLOCKED"]);
const headingClassName = "font-serif text-heading-sm tracking-tight text-ink outline-none";
const bodyClassName = "mt-xs text-body-sm text-ink-soft";

export function ResetSteps() {
  const [step, setStep] = useState<Step>({ name: "checking" });
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string>();
  /** The refusal does not say whether the link still works, so a new one is offered too. */
  const [offerLink, setOfferLink] = useState(false);
  const form = useRef<HTMLFormElement>(null);
  const inFlight = useRef(false);
  const heading = useRef<HTMLHeadingElement>(null);
  const opened = useRef(step.name);
  /** The link's token, and the only place this page keeps it. Undefined until read, null when there is none, and from the moment the page is left. */
  const link = useRef<string | null | undefined>(undefined);

  useEffect(() => {
    // Reading the address clears it, so a second run of this effect (React Strict Mode in development) must not read again.
    if (link.current === undefined) link.current = takeLinkToken();
    setStep(link.current ? { name: "password" } : NO_LINK);
  }, []);

  useEffect(() => {
    // Whoever picks up the device can press Back, and the browser may show this page as it was left. The server holds
    // nothing, so the page forgets the link and what was typed when it is left and loads again when it comes back.
    const left = () => {
      link.current = null;
      form.current?.reset();
      flushSync(() => setError(undefined));
    };
    const restored = (event: PageTransitionEvent) => {
      if (!event.persisted) return;
      left();
      setStep({ name: "checking" });
      window.location.reload();
    };
    // Another link, pasted into this page, changes only the fragment, and the page would not load again by itself.
    const pasted = () => { if (window.location.hash.includes("token_hash=")) window.location.reload(); };
    window.addEventListener("pagehide", left);
    window.addEventListener("pageshow", restored);
    window.addEventListener("hashchange", pasted);
    return () => {
      window.removeEventListener("pagehide", left);
      window.removeEventListener("pageshow", restored);
      window.removeEventListener("hashchange", pasted);
    };
  }, []);

  // A new step replaces the control that had focus, so focus moves to what it says.
  useEffect(() => {
    if (opened.current === step.name) return;
    opened.current = step.name;
    heading.current?.focus();
  }, [step.name]);

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (inFlight.current) return;
    const values = new FormData(event.currentTarget);
    const password = String(values.get("password") ?? "");
    const confirm = String(values.get("confirm") ?? "");
    setOfferLink(false);
    const problem = newPasswordProblem(password, confirm);
    if (problem) { setError(RECOVERY_REFUSALS[problem].message); return; }
    if (!link.current) { setStep(NO_LINK); return; }
    inFlight.current = true;
    setPending(true);
    setError(undefined);
    const answer = await postRecovery("/password", { tokenHash: link.current, password, confirm }, "PASSWORD_UNCONFIRMED");
    form.current?.reset();
    inFlight.current = false;
    setPending(false);
    if (answer.ok && answer.body.changed === true) {
      link.current = null;
      // Other open windows of this browser still show the session that just ended.
      announcePilotSessionChange();
      setStep({ name: "done", signedOut: answer.body.signedOut === true });
      return;
    }
    const refusal = answer.ok ? "PASSWORD_UNCONFIRMED" : answer.code;
    if (!ENDED.has(refusal)) { setError(RECOVERY_REFUSALS[refusal].message); setOfferLink(refusal === "UNAVAILABLE"); return; }
    // The change may have been made and this browser signed out, so other tabs ask the server.
    if (refusal === "PASSWORD_UNCONFIRMED") askOtherTabsToRecheck();
    link.current = null;
    setStep({ name: "ended", heading: ENDED_HEADING[refusal] ?? "You need a new link", message: RECOVERY_REFUSALS[refusal].message, signIn: SIGN_IN_FIRST.has(refusal) });
  }

  if (step.name === "checking") {
    return (
      <>
        <h1 ref={heading} tabIndex={-1} className={headingClassName}>Set a new password</h1>
        <noscript><p className={bodyClassName}>This page needs JavaScript. Turn it on, then open the link in your email again.</p></noscript>
        <a href="/login" className={`mt-sm ${linkClassName}`}>Back to sign in</a>
      </>
    );
  }

  if (step.name === "password") {
    const describedBy = error ? "reset-hint reset-error" : "reset-hint";
    return (
      <>
        <h1 ref={heading} tabIndex={-1} className={headingClassName}>Choose a new password</h1>
        <p className={bodyClassName}>The link works once, so finish on this device. {OTHER_SIGN_INS}</p>
        <form ref={form} action="/login/reset" method="post" onSubmit={save} aria-busy={pending} className="mt-lg flex flex-col gap-md">
          <div className="flex flex-col gap-xs">
            <label htmlFor="reset-password" className={labelClassName}>New password</label>
            <input id="reset-password" readOnly={pending} type="password" name="password" autoComplete="new-password" required minLength={NEW_PASSWORD_MIN} maxLength={256}
              autoCapitalize="none" autoCorrect="off" spellCheck={false} aria-describedby={describedBy} className={inputClassName} />
            <p id="reset-hint" className="text-body-sm text-ink-soft">At least {NEW_PASSWORD_MIN} characters.</p>
          </div>
          <div className="flex flex-col gap-xs">
            <label htmlFor="reset-confirm" className={labelClassName}>New password again</label>
            <input id="reset-confirm" readOnly={pending} type="password" name="confirm" autoComplete="new-password" required maxLength={256}
              autoCapitalize="none" autoCorrect="off" spellCheck={false} aria-describedby={error ? "reset-error" : undefined} className={inputClassName} />
          </div>
          {error && <FormError id="reset-error">{error}</FormError>}
          <SubmitButton pending={pending} pendingLabel="Saving…">Save password</SubmitButton>
        </form>
        <div className="mt-lg flex flex-wrap gap-x-md border-t border-rule pt-md">
          {error && offerLink && <a href="/login/forgot" className={linkClassName}>Ask for a new link</a>}
          <a href="/login" className={linkClassName}>Back to sign in</a>
        </div>
      </>
    );
  }

  if (step.name === "done") {
    return (
      <>
        <h1 ref={heading} tabIndex={-1} className={headingClassName}>Your password is changed</h1>
        <p className={bodyClassName}>
          {step.signedOut ? `Sign in with the new one. ${ACCESS_LINGERS}` : `We couldn't confirm that every device was signed out. To do that, ${END_OTHER_SESSIONS}.`}
        </p>
        <a href="/login" className={`mt-lg ${primaryClassName}`}>Sign in</a>
      </>
    );
  }

  return (
    <>
      <h1 ref={heading} tabIndex={-1} className={headingClassName}>{step.heading}</h1>
      <p className={bodyClassName}>{step.message}</p>
      {step.signIn ? (
        <>
          <a href="/login" className={`mt-lg ${primaryClassName}`}>Sign in</a>
          <a href="/login/forgot" className={`mt-sm ${linkClassName}`}>Ask for a new link</a>
        </>
      ) : (
        <>
          <a href="/login/forgot" className={`mt-lg ${primaryClassName}`}>Ask for a new link</a>
          <a href="/login" className={`mt-sm ${linkClassName}`}>Back to sign in</a>
        </>
      )}
    </>
  );
}
