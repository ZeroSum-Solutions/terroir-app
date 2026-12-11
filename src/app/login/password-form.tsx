"use client";

import { useRef, useState, type FormEvent, type ReactNode } from "react";
import { Loader2 } from "lucide-react";
import { safeNext } from "@/lib/api/safe-redirect";
import { classifyPilotRoute } from "@/lib/pilot/route-policy";

const inputClassName =
  "min-h-11 rounded-pill border border-rule bg-surface px-md text-[16px] text-ink outline-none transition-colors focus-visible:border-accent focus-ring";
const SIGN_IN_ERROR = "Sign-in failed. Check your email and password, then try again.";

export function normalizePostLoginPath(next: string): string {
  const url = new URL(safeNext(next, "/pilot"), "https://terroir.invalid");
  return url.pathname.startsWith("/pilot") && classifyPilotRoute(url.pathname, "GET") === "candidate-page"
    ? url.pathname + url.search + url.hash
    : "/pilot";
}

export function PasswordForm({ nextPath, initialError, footer }: {
  nextPath: string;
  initialError?: string;
  footer?: ReactNode;
}) {
  const [pending, setPending] = useState(false);
  const [error, setError] = useState(initialError);
  const inFlight = useRef(false);

  async function signIn(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (inFlight.current) return;
    inFlight.current = true;
    const form = event.currentTarget;
    const values = new FormData(form);
    let navigating = false;
    setPending(true);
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
      const result: unknown = response.ok ? await response.json() : null;
      if (!result || typeof result !== "object" || !("authenticated" in result) || result.authenticated !== true) {
        throw new Error("Sign-in rejected");
      }
      window.location.assign(normalizePostLoginPath(nextPath));
      navigating = true;
    } catch {
      setError(SIGN_IN_ERROR);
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
      <label htmlFor="login-email" className="flex flex-col gap-xs">
        <span className="text-caption font-medium uppercase text-grey">Work email</span>
        <input id="login-email" type="email" name="email" autoComplete="email" inputMode="email" required
          aria-describedby={error ? "login-error" : undefined} placeholder="you@restaurant.com…" className={inputClassName} />
      </label>
      <label htmlFor="login-password" className="flex flex-col gap-xs">
        <span className="text-caption font-medium uppercase text-grey">Password</span>
        <input id="login-password" type="password" name="password" autoComplete="current-password" required minLength={6} maxLength={256}
          aria-describedby={error ? "login-error" : undefined} placeholder="At least 6 characters" className={inputClassName} />
      </label>
      {error && <div id="login-error" role="alert" aria-live="assertive"
        className="rounded-md border border-risk-ink/30 bg-risk-wash p-md text-[13px] text-risk-ink">{error}</div>}
      <button type="submit" disabled={pending} aria-disabled={pending}
        className="flex min-h-11 items-center justify-center gap-xs rounded-pill bg-primary px-md text-[14px] font-medium text-seal-ink outline-none transition-colors hover:bg-primary-hover focus-ring disabled:cursor-not-allowed disabled:opacity-70 disabled:hover:bg-primary">
        {pending ? <><Loader2 className="h-4 w-4 animate-spin motion-reduce:animate-none" strokeWidth={2} aria-hidden />Working…</> : "Sign in"}
      </button>
      {footer}
    </form>
  );
}
