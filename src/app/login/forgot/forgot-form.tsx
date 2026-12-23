"use client";

import { useEffect, useRef, useState, useSyncExternalStore, type FormEvent } from "react";
import { RECOVERY_REFUSALS } from "@/app/api/pilot/session/recovery/recovery-messages";
import { FormError, inputClassName, labelClassName, linkClassName, SubmitButton } from "../auth-ui";
import { postRecovery } from "../recovery-client";

/** Enough to spot a typing slip, not enough for the next person at a shared tablet to read the address. */
export function maskEmail(email: string): string {
  const at = email.lastIndexOf("@");
  return at < 1 ? "that address" : `${[...email][0]}•••${email.slice(at)}`;
}

const never = () => () => {};

export function ForgotForm() {
  /** False in the page as sent. Until the script runs, the button would post to a page that takes no posts. */
  const ready = useSyncExternalStore(never, () => true, () => false);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string>();
  const [sentTo, setSentTo] = useState<string>();
  const inFlight = useRef(false);
  const sentHeading = useRef<HTMLHeadingElement>(null);
  const field = useRef<HTMLInputElement>(null);
  const again = useRef(false);

  useEffect(() => { if (sentTo) sentHeading.current?.focus(); else if (again.current) field.current?.focus(); }, [sentTo]);

  async function send(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (inFlight.current) return;
    inFlight.current = true;
    const email = String(new FormData(event.currentTarget).get("email") ?? "").trim();
    setPending(true);
    setError(undefined);
    const answer = await postRecovery("", { email });
    inFlight.current = false;
    setPending(false);
    if (answer.ok && answer.body.accepted === true) setSentTo(maskEmail(email));
    else setError(RECOVERY_REFUSALS[answer.ok ? "UNAVAILABLE" : answer.code].message);
  }

  if (sentTo) {
    return (
      <div role="status">
        <h1 ref={sentHeading} tabIndex={-1} className="font-serif text-heading-sm tracking-tight text-ink outline-none">Check your email</h1>
        <p className="mt-xs text-body-sm text-ink-soft">
          If <span className="font-medium text-ink [overflow-wrap:anywhere]">{sentTo}</span> has a Terroir account, we&apos;ll email it a link to set a new password. The link works once, for one hour.
        </p>
        <p className="mt-sm text-body-sm text-ink-soft">
          Nothing after a few minutes? Check your spam folder, or ask the owner of your venue&apos;s account.
        </p>
        <button type="button" onClick={() => { again.current = true; setSentTo(undefined); }} className={`mt-sm ${linkClassName}`}>Use another email</button>
      </div>
    );
  }

  return (
    <>
      <h1 className="font-serif text-heading-sm tracking-tight text-ink">Set a new password</h1>
      <p className="mt-xs text-body-sm text-ink-soft">Enter your work email. We&apos;ll send you a link to choose a new password.</p>
      <form action="/login/forgot" method="post" onSubmit={send} aria-busy={pending} className="mt-lg flex flex-col gap-md">
        <div className="flex flex-col gap-xs">
          <label htmlFor="forgot-email" className={labelClassName}>Work email</label>
          <input ref={field} id="forgot-email" type="email" name="email" autoComplete="email" inputMode="email" required maxLength={320} autoCapitalize="none" spellCheck={false}
            aria-describedby={error ? "forgot-error" : undefined} placeholder="you@restaurant.com" className={inputClassName} />
        </div>
        {error && <FormError id="forgot-error">{error}</FormError>}
        <noscript><p className="text-body-sm text-ink-soft">This page needs JavaScript. Turn it on, or ask the owner of your venue&apos;s account.</p></noscript>
        <SubmitButton pending={pending} disabled={!ready} pendingLabel="Sending…">Send the link</SubmitButton>
      </form>
    </>
  );
}
