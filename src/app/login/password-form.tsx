"use client";

import { useRef, useState, type FormEvent, type ReactNode } from "react";
import { Eye, EyeOff } from "lucide-react";
import { safeNext } from "@/lib/api/safe-redirect";
import { announcePilotSessionChange } from "@/lib/pilot/navigation-events";
import { classifyPilotRoute } from "@/lib/pilot/route-policy";
import { FormError, inputClassName, labelClassName, linkClassName, SubmitButton } from "./auth-ui";

// Each message says only what the response showed; none repeats server detail.
const CREDENTIALS_ERROR = "That email and password don't match an account. Check them and try again.";
const RATE_ERROR = "Too many sign-in attempts. Wait a minute, then try again.";
const UNAVAILABLE_ERROR = "Sign-in isn't available right now. Check your connection and try again.";

const ORIGIN_ERROR = "This web address can't be used to sign in. Open Terroir from the link you were given and try again. If this keeps happening, contact your Terroir contact.";

/** Shared with the sign-in on the pilot page so both say the same thing. */
export function failureMessage(status: number | null): string {
  if (status === 400 || status === 401) return CREDENTIALS_ERROR;
  if (status === 403) return ORIGIN_ERROR;
  if (status === 429) return RATE_ERROR;
  return UNAVAILABLE_ERROR;
}

export function normalizePostLoginPath(next: string): string {
  const url = new URL(safeNext(next, "/pilot"), "https://terroir.invalid");
  return url.pathname.startsWith("/pilot") && classifyPilotRoute(url.pathname, "GET") === "candidate-page"
    ? url.pathname + url.search + url.hash
    : "/pilot";
}

export function PasswordForm({ nextPath, initialError, footer, passwordReset = false }: {
  nextPath: string;
  initialError?: string;
  footer?: ReactNode;
  /** Only where reset links can be delivered. */
  passwordReset?: boolean;
}) {
  const [pending, setPending] = useState(false);
  const [error, setError] = useState(initialError);
  const [showPassword, setShowPassword] = useState(false);
  const inFlight = useRef(false);

  async function signIn(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (inFlight.current) return;
    inFlight.current = true;
    const form = event.currentTarget;
    const values = new FormData(form);
    let navigating = false;
    let status: number | null = null;
    setPending(true);
    setShowPassword(false);
    setError(undefined);
    try {
      const response = await fetch("/api/pilot/session", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        credentials: "same-origin",
        cache: "no-store",
        redirect: "error",
        body: JSON.stringify({ email: values.get("email"), password: values.get("password") }),
      });
      status = response.status;
      const result: unknown = response.ok ? await response.json() : null;
      if (!result || typeof result !== "object" || !("authenticated" in result) || result.authenticated !== true) {
        throw new Error("Sign-in rejected");
      }
      // Other open windows still show the previous person until they are told.
      announcePilotSessionChange();
      window.location.assign(normalizePostLoginPath(nextPath));
      navigating = true;
    } catch {
      setError(failureMessage(status));
    } finally {
      const password = form.elements.namedItem("password");
      if (password instanceof HTMLInputElement) password.value = "";
      if (!navigating) {
        inFlight.current = false;
        setPending(false);
      }
    }
  }

  return (
    <form action="/login" method="post" onSubmit={signIn} className="flex flex-col gap-md" aria-busy={pending}>
      {/* This space is always kept, so a message moves neither the fields nor the button. */}
      <div className="flex min-h-[4.25rem] flex-col justify-end">
        {error && <FormError id="login-error">{error}</FormError>}
      </div>
      <div className="flex flex-col gap-xs">
        <label htmlFor="login-email" className={labelClassName}>Work email</label>
        <input id="login-email" type="email" name="email" autoComplete="email" inputMode="email" required autoCapitalize="none" spellCheck={false}
          aria-describedby={error ? "login-error" : undefined} placeholder="you@restaurant.com" className={inputClassName} />
      </div>
      <div className="flex flex-col gap-xs">
        <label htmlFor="login-password" className={labelClassName}>Password</label>
        <div className="relative">
          <input id="login-password" type={showPassword ? "text" : "password"} name="password" autoComplete="current-password" required minLength={6} maxLength={256}
            autoCapitalize="none" autoCorrect="off" spellCheck={false}
            aria-describedby={error ? "login-error" : undefined} className={`${inputClassName} pr-[3.25rem]`} />
          <button type="button" onClick={() => setShowPassword((value) => !value)} aria-pressed={showPassword} aria-controls="login-password" aria-label="Show password"
            className="absolute inset-y-0 right-0 inline-flex min-h-11 min-w-11 items-center justify-center rounded-pill text-ink-soft transition-colors hover:text-ink focus-ring">
            {showPassword ? <EyeOff size={20} strokeWidth={1.75} aria-hidden="true" /> : <Eye size={20} strokeWidth={1.75} aria-hidden="true" />}
          </button>
        </div>
      </div>
      <SubmitButton pending={pending} pendingLabel="Signing in…">Sign in</SubmitButton>
      {footer}
      {passwordReset && <a href="/login/forgot" className={`${linkClassName} self-start`}>Forgot your password?</a>}
    </form>
  );
}
