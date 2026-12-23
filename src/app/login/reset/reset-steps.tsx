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
  | { name: "continue"; endsAt: number }
  | { name: "password"; email: string; endsAt: number }
  | { name: "unread" }
  | { name: "ended"; heading?: string; message: string }
  | { name: "let-go"; maybeSaved: boolean }
  | { name: "devices" };

const SIGN_IN_AGAIN = "/login?reset_done=1";
const NO_LINK = { name: "ended", heading: "Open the link in your email", message: "This page needs the link from your newest password email. If you used that link already, ask for a new one." } as const;
const MINUTES = RECOVERY_SECONDS / 60;
const TIME_RAN_OUT = { name: "ended", heading: "Time ran out", message: `A reset stays open for only ${MINUTES} minutes, so nobody else can finish it on this device.` } as const;
const MAYBE_SAVED = `Your last save may have gone through, so try signing in with the new password first. Other devices may still be signed in: ${END_OTHER_SESSIONS}.`;
const FORGOTTEN = { ...NO_LINK, message: `This page no longer has your link. We couldn't check for an older reset, which may stay open on this device for up to ${MINUTES} minutes.` } as const;
const NOT_CLOSED = `We couldn't close this reset. It may stay open on this device for up to ${MINUTES} minutes. Try again, or wait here until it closes.`;
const endsIn = (seconds: number) => Date.now() + seconds * 1000;
/** Refusals after which only a new link helps. */
const ENDED: ReadonlySet<RecoveryRefusal> = new Set(["LINK_INVALID", "LINK_REQUIRED"]);
const headingClassName = "font-serif text-heading-sm tracking-tight text-ink outline-none";
const bodyClassName = "mt-xs text-body-sm text-ink-soft";

export function ResetSteps() {
  const [step, setStep] = useState<Step>({ name: "checking" });
  const [busy, setBusy] = useState<"form" | "leaving" | null>(null);
  const pending = busy === "form";
  const [error, setError] = useState<string>();
  const inFlight = useRef(false);
  /** A save got no clear answer, so what follows must not read as if nothing changed. */
  const maybeSaved = useRef(false);
  const heading = useRef<HTMLHeadingElement>(null);
  const opened = useRef(step.name);
  /**
   * The link's token, and the only place this page keeps it. Undefined until the address was read, which happens once.
   * Null when there is none, and from the moment the page is left.
   */
  const link = useRef<string | null>(undefined);

  useEffect(() => {
    if (link.current === undefined) link.current = takeLinkToken();
    if (link.current) setStep({ name: "continue", endsAt: endsIn(RECOVERY_SECONDS) });
    else void check();
  }, []);

  useEffect(() => {
    // Whoever picks up the device can press Back. The browser may then show this page as it was left, so it keeps
    // nothing: it forgets the link when it is left, and loads again when it comes back.
    const left = () => { link.current = null; };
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

  // Someone may walk away with the page open.
  const endsAt = "endsAt" in step ? step.endsAt : null;
  useEffect(() => {
    if (endsAt === null) return;
    let timer: number;
    const wait = (ms: number) => { timer = window.setTimeout(close, ms); };
    const close = () => {
      // A save, or leaving, that has begun gives its own answer.
      if (inFlight.current) return wait(1000);
      // The cookie runs out by itself, and the server refuses it a minute later.
      link.current = null;
      setError(undefined);
      setStep({ ...TIME_RAN_OUT, message: withSaved(TIME_RAN_OUT.message) });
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

  const withSaved = (message: string) => maybeSaved.current ? `${message} ${MAYBE_SAVED}` : message;

  async function check() {
    setStep({ name: "checking" });
    const open = await readRecovery();
    if (!open) setStep({ name: "unread" });
    else setStep(open.ready ? { name: "password", email: open.email, endsAt: endsIn(open.secondsLeft) } : NO_LINK);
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
    if (ENDED.has(refusal)) setStep({ name: "ended", message: withSaved(RECOVERY_REFUSALS[refusal].message) });
    else setError(RECOVERY_REFUSALS[refusal].message);
  }

  function openLink(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    void run(async () => {
      if (!link.current) { setStep(NO_LINK); return null; }
      const answer = await postRecovery("/verify", { tokenHash: link.current });
      // Used up, or dead.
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
      link.current = null;
      const end = await closeRecovery();
      if (end === "unknown" && step.name === "continue") { setStep(FORGOTTEN); return null; }
      if (end === "unknown") { setError(NOT_CLOSED); return null; }
      if (end === "let-go") { setStep({ name: "let-go", maybeSaved: maybeSaved.current }); return null; }
      // Replaced, so the browser's Back does not lead to this form again.
      window.location.replace("/login");
      return "leaving";
    });
  }

  const leave = (
    <div className="mt-lg border-t border-rule pt-md">
      <button type="button" onClick={backToSignIn} disabled={busy !== null} className={linkClassName}>Back to sign in</button>
    </div>
  );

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
        <form action="/login/reset" method="post" onSubmit={openLink} aria-busy={busy !== null} className="mt-lg flex flex-col gap-md">
          {error && <FormError id="reset-error">{error}</FormError>}
          <SubmitButton pending={pending} disabled={busy !== null} pendingLabel="Checking the link…">Continue</SubmitButton>
        </form>
        {leave}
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
        {leave}
      </>
    );
  }

  if (step.name === "unread") {
    return (
      <>
        <h1 ref={heading} tabIndex={-1} className={headingClassName}>We couldn&apos;t check your reset</h1>
        <p className={bodyClassName}>It may still be open in this browser. Check your connection, then try again.</p>
        <button type="button" onClick={() => void check()} className={`mt-lg w-full ${primaryClassName}`}>Try again</button>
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
