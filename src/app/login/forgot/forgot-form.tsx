"use client";

import { useEffect, useRef, useState, type FormEvent } from "react";
import { RECOVERY_REFUSALS } from "@/app/api/pilot/session/recovery/recovery-messages";
import { FormError, inputClassName, labelClassName, SubmitButton } from "../auth-ui";
import { postRecovery } from "../recovery-client";

export function ForgotForm() {
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string>();
  const [sentTo, setSentTo] = useState<string>();
  const inFlight = useRef(false);
  const sentHeading = useRef<HTMLHeadingElement>(null);

  useEffect(() => { if (sentTo) sentHeading.current?.focus(); }, [sentTo]);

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
    if (answer.ok && answer.body.accepted === true) setSentTo(email);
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
          Nothing after a few minutes? Check your spam folder and the spelling above, or ask the owner of your venue&apos;s account.
        </p>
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
          <input id="forgot-email" type="email" name="email" autoComplete="email" inputMode="email" required maxLength={320} autoCapitalize="none" spellCheck={false}
            aria-describedby={error ? "forgot-error" : undefined} placeholder="you@restaurant.com" className={inputClassName} />
        </div>
        {error && <FormError id="forgot-error">{error}</FormError>}
        <SubmitButton pending={pending} pendingLabel="Sending…">Send the link</SubmitButton>
      </form>
    </>
  );
}
