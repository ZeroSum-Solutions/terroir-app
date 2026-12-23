"use client";

import { useEffect, useRef, useState, type FormEvent } from "react";
import { END_OTHER_SESSIONS, newPasswordProblem, RECOVERY_REFUSALS, RECOVERY_SECONDS, type RecoveryRefusal } from "@/app/api/pilot/session/recovery/recovery-messages";
import { NEW_PASSWORD_MIN } from "@/lib/pilot/account-contract";
import { announcePilotSessionChange, askOtherTabsToRecheck } from "@/lib/pilot/navigation-events";
import { FormError, inputClassName, labelClassName, linkClassName, primaryClassName, SubmitButton } from "../auth-ui";
import { closeRecovery, postRecovery, readRecovery } from "../recovery-client";
import { takeLinkToken } from "./link-token";

type Step =
  | { name: "checking" }
  | { name: "continue"; tokenHash: string }
  | { name: "password"; email: string; endsAt: number }
  | { name: "unread" }
  | { name: "ended"; heading?: string; message: string }
  | { name: "let-go"; maybeSaved: boolean }
  | { name: "devices" };

const SIGN_IN_AGAIN = "/login?reset_done=1";
const NO_LINK = { name: "ended", heading: "Open the link in your email", message: "This page needs the link from your newest password email. If you used that link already, ask for a new one." } as const;
const MINUTES = RECOVERY_SECONDS / 60;
const TIME_RAN_OUT = { name: "ended", heading: "Time ran out", message: `A reset closes ${MINUTES} minutes after you continue, so nobody else can finish it on this device.` } as const;
const MAYBE_SAVED = `Your last save may have gone through, so try signing in with the new password first. Other devices may still be signed in: ${END_OTHER_SESSIONS}.`;
const NOT_CLOSED = `We couldn't close this reset. It may stay open on this device for up to ${MINUTES} minutes. Try again, or wait here until it closes.`;
/** The page closes the reset this long before its cookie runs out, while the server can still end it. */
const CLOSE_EARLY_SECONDS = 5;
/** Ends the reset this page had, unless another tab of this browser has opened a newer one since. */
async function closeExpired() {
  const open = await readRecovery();
  if (open && open.secondsLeft <= 2 * CLOSE_EARLY_SECONDS) await closeRecovery();
}
const endsIn = (seconds: number) => Date.now() + (seconds - CLOSE_EARLY_SECONDS) * 1000;
/** Refusals after which only a new link helps. */
const ENDED: ReadonlySet<RecoveryRefusal> = new Set(["LINK_INVALID", "LINK_REQUIRED"]);
const headingClassName = "font-serif text-heading-sm tracking-tight text-ink outline-none";
const bodyClassName = "mt-xs text-body-sm text-ink-soft";

export function ResetSteps() {
  const [step, setStep] = useState<Step>({ name: "checking" });
  const [checks, setChecks] = useState(0);
  const [busy, setBusy] = useState<"form" | "leaving" | null>(null);
  const pending = busy === "form";
  const [error, setError] = useState<string>();
  const inFlight = useRef(false);
  /** A save got no clear answer, so what follows must not read as if nothing changed. */
  const maybeSaved = useRef(false);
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
      else setStep(open.ready ? { name: "password", email: open.email, endsAt: endsIn(open.secondsLeft) } : NO_LINK);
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

  // The browser can bring this page back as it was left, with what was typed. Then it starts over.
  useEffect(() => {
    const restored = (event: PageTransitionEvent) => {
      if (!event.persisted) return;
      inFlight.current = false;
      setBusy(null);
      setError(undefined);
      setStep({ name: "checking" });
      setChecks((count) => count + 1);
    };
    window.addEventListener("pageshow", restored);
    return () => window.removeEventListener("pageshow", restored);
  }, []);

  // Someone may walk away with the form open.
  const endsAt = step.name === "password" ? step.endsAt : null;
  useEffect(() => {
    if (endsAt === null) return;
    let timer: number;
    const wait = (ms: number) => { timer = window.setTimeout(close, ms); };
    const close = () => {
      // A save, or leaving, that has begun gives its own answer.
      if (inFlight.current) return wait(1000);
      // The form goes at once and the cookie runs out by itself, so the answer changes nothing here.
      void closeExpired();
      setError(undefined);
      setStep(maybeSaved.current ? { ...TIME_RAN_OUT, message: `${TIME_RAN_OUT.message} ${MAYBE_SAVED}` } : TIME_RAN_OUT);
    };
    wait(Math.max(endsAt - Date.now(), 0));
    return () => window.clearTimeout(timer);
  }, [endsAt]);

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

  /** One request at a time. Work that ends in "leaving" keeps the page busy until the browser is gone. */
  async function run(work: () => Promise<RecoveryRefusal | "leaving" | null>) {
    if (inFlight.current) return;
    inFlight.current = true;
    setBusy("form");
    setError(undefined);
    const refusal = await work();
    if (refusal === "leaving") { setBusy("leaving"); return; }
    inFlight.current = false;
    setBusy(null);
    if (!refusal) return;
    if (ENDED.has(refusal)) setStep({ name: "ended", message: RECOVERY_REFUSALS[refusal].message });
    else setError(RECOVERY_REFUSALS[refusal].message);
  }

  function openLink(event: FormEvent<HTMLFormElement>, token: string) {
    event.preventDefault();
    void run(async () => {
      const answer = await postRecovery("/verify", { tokenHash: token });
      // Used up or dead: a page that starts over must not offer it again.
      if (answer.ok || ENDED.has(answer.code)) link.current = null;
      if (!answer.ok) return answer.code;
      if (answer.body.ready !== true) return "UNAVAILABLE";
      setStep({ name: "password", email: typeof answer.body.email === "string" ? answer.body.email : "", endsAt: endsIn(RECOVERY_SECONDS) });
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
        if (refusal === "PASSWORD_UNCONFIRMED") { maybeSaved.current = true; askOtherTabsToRecheck(); }
        return refusal;
      }
      // Other open windows of this browser still show the session that just ended.
      announcePilotSessionChange();
      if (answer.body.signedOut !== true) { setStep({ name: "devices" }); return null; }
      // Sign-in is served as a document only; the proxy refuses a router fetch for it.
      // eslint-disable-next-line @next/next/no-location-assign-relative-destination
      window.location.assign(SIGN_IN_AGAIN);
      return "leaving";
    });
  }

  function backToSignIn() {
    void run(async () => {
      setBusy("leaving");
      const end = await closeRecovery();
      if (end === "unknown") { setError(NOT_CLOSED); return null; }
      if (end === "let-go") { setStep({ name: "let-go", maybeSaved: maybeSaved.current }); return null; }
      // Replaced, so the browser's Back does not lead to this form again.
      window.location.replace("/login");
      return "leaving";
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
          Finish within {MINUTES} minutes. Saving it signs this account out everywhere.
        </p>
        <form action="/login/reset" method="post" onSubmit={savePassword} aria-busy={busy !== null} className="mt-lg flex flex-col gap-md">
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
          <SubmitButton pending={pending} disabled={busy !== null} pendingLabel="Saving…">Save password</SubmitButton>
        </form>
        <div className="mt-lg border-t border-rule pt-md">
          <button type="button" onClick={backToSignIn} disabled={busy !== null} className={linkClassName}>Back to sign in</button>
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

  if (step.name === "let-go") {
    return (
      <>
        <h1 ref={heading} tabIndex={-1} className={headingClassName}>Reset closed on this device</h1>
        <p className={bodyClassName}>We couldn&apos;t confirm that it ended on our side. It can&apos;t be used from this device any more, and it runs out by itself within an hour.{step.maybeSaved ? ` ${MAYBE_SAVED}` : null}</p>
        <a href="/login" className={`mt-lg ${primaryClassName}`}>Sign in</a>
      </>
    );
  }

  if (step.name === "devices") {
    return (
      <>
        <h1 ref={heading} tabIndex={-1} className={headingClassName}>Your password is changed</h1>
        <p className={bodyClassName}>We couldn&apos;t confirm that other devices were signed out. To end them, {END_OTHER_SESSIONS}. Or sign out on any shared device yourself.</p>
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
