"use client";

import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { type FormEvent, useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { selectedWorkspace, workspacesSchema, workspaceHref, workspaceKey, type WorkspaceContext } from "@/domains/personas/workspace-context";
import { announcePilotSessionChange, isPilotVisibilityCheck, requestWorkspaceNavigation } from "@/lib/pilot/navigation-events";
import { readFetch } from "@/lib/pilot/read-fetch";
import { signOutOfPilot } from "@/lib/pilot/sign-out";
import { failureMessage } from "../login/password-form";
import { useAnswerGuard } from "./setup/setup-api";
import { useRetryOnReconnect } from "./shell/connection-notice";
import { JOIN } from "./home/home-destination";
import { WorkspaceHome } from "./home/workspace-home";
import { PressButton, SECONDARY_LINK } from "@/components/terroir-ui/press-button";
import { cn } from "@/lib/utils";

type ViewState = { kind: "loading" | "denied" | "unavailable" } | { kind: "signed-out"; message?: string } | { kind: "sign-out-unfinished"; message: string } | { kind: "ready"; contexts: WorkspaceContext[]; member?: true };
const CARD = "rounded-card border border-rule bg-surface p-lg shadow-card sm:p-xl";
/** On a phone the home page is already a stack of cards, so the frame around them only appears on wider screens. */
const HOME_FRAME = "sm:rounded-card sm:border sm:border-rule sm:bg-surface sm:p-xl sm:shadow-card";
const INPUT =
  "mt-xs min-h-11 w-full rounded-pill border border-edge bg-surface-raised px-md text-base text-ink transition-colors placeholder:text-grey hover:border-mark/50 focus:bg-surface focus-ring";

export function HomeLoading() {
  return (
    <section className={CARD}>
      <p role="status" className="text-control text-ink-soft">Opening your wine…</p>
    </section>
  );
}

/** The chosen workspace is in the address, so the header knows it too and can offer switching and Personalize. */
export function PilotClient() {
  const router = useRouter();
  const params = useSearchParams();
  const [state, setState] = useState<ViewState>({ kind: "loading" });
  const [submitting, setSubmitting] = useState(false);
  const headingRef = useRef<HTMLHeadingElement>(null);
  const generation = useRef(0);
  const readController = useRef<AbortController | null>(null);
  const interacted = useRef(false);
  const signedOut = useRef(false);
  const probeEpoch = useRef(0);
  const probeController = useRef<AbortController | null>(null);
  /** The generation of the sign-in in flight; only that attempt may clear it. */
  const signingIn = useRef<number | null>(null);
  const answerGuard = useAnswerGuard();
  /** Any newer read, a sign-in or leaving the page makes an older silent check stale. */
  const cancelProbe = useCallback(() => { probeEpoch.current++; probeController.current?.abort(); }, []);
  const load = useCallback(async () => {
    cancelProbe();
    const epoch = ++generation.current;
    readController.current?.abort(); const controller = new AbortController(); readController.current = controller;
    setState({ kind: "loading" });
    try {
      const response = await readFetch("/api/pilot/workspaces", { cache: "no-store", signal: controller.signal });
      const parsed = response.ok ? workspacesSchema.safeParse(await response.json().catch(() => null)) : null;
      if (epoch !== generation.current) return;
      setState(response.status === 401 ? { kind: "signed-out" } : response.status === 403 ? { kind: "denied" } : response.ok && parsed?.success ? { kind: "ready", contexts: parsed.data.contexts, member: parsed.data.member } : { kind: "unavailable" });
    } catch { if (epoch === generation.current) setState({ kind: "unavailable" }); }
  }, [cancelProbe]);
  /** Asks who is signed in without touching the screen; only a signed-in answer (ok or denied) replaces the form, so a typed email survives a 401 or a server blip. */
  const probe = useCallback(async () => {
    if (signingIn.current !== null) return;
    cancelProbe();
    const epoch = probeEpoch.current; const controller = new AbortController(); probeController.current = controller;
    try {
      const response = await readFetch("/api/pilot/workspaces", { cache: "no-store", signal: controller.signal });
      if (epoch === probeEpoch.current && signingIn.current === null && signedOut.current && (response.ok || response.status === 403)) void load();
    } catch { /* Still signed out as far as anyone can tell; the form stays. */ }
  }, [load, cancelProbe]);
  useEffect(() => {
    const requests = generation; const controller = readController; let active = true;
    queueMicrotask(() => { if (active) void load(); });
    const changed = (event: Event) => {
      // Coming back to the tab must not unmount a sign-in form that has an email typed in it.
      if (isPilotVisibilityCheck(event)) { if (signedOut.current) { void probe(); return; } } else { signingIn.current = null; setSubmitting(false); }
      void load();
    };
    window.addEventListener("terroir:session-changed", changed);
    return () => { active = false; requests.current++; controller.current?.abort(); cancelProbe(); window.removeEventListener("terroir:session-changed", changed); };
  }, [load, probe, cancelProbe]);
  useLayoutEffect(() => { signedOut.current = state.kind === "signed-out"; }, [state.kind]);
  useRetryOnReconnect(state.kind === "unavailable", () => void load());
  const current = state.kind === "ready" ? selectedWorkspace(state.contexts, params) : null;
  const currentKey = current ? workspaceKey(current) : null;
  useEffect(() => { if (interacted.current) headingRef.current?.focus(); }, [state.kind, currentKey]);

  async function signIn(event: FormEvent<HTMLFormElement>) {
    event.preventDefault(); readController.current?.abort(); cancelProbe(); const epoch = ++generation.current; signingIn.current = epoch; interacted.current = true;
    const formElement = event.currentTarget; const form = new FormData(formElement); setSubmitting(true);
    setState((was) => was.kind === "signed-out" && was.message ? { kind: "signed-out" } : was);
    try {
      const response = await fetch("/api/pilot/session", { method: "POST", headers: { "Content-Type": "application/json" }, cache: "no-store", redirect: "error", body: JSON.stringify({ email: form.get("email"), password: form.get("password") }) });
      const answer: unknown = response.ok ? await response.json() : null;
      if (response.ok && (!answer || typeof answer !== "object" || !("authenticated" in answer) || answer.authenticated !== true)) throw new Error("Sign-in rejected");
      if (response.ok) {
        const current = epoch === generation.current;
        announcePilotSessionChange();
        if (current && requestWorkspaceNavigation("/pilot/start")) router.push("/pilot/start");
        return;
      }
      if (epoch !== generation.current) return;
      // The form stays, with the email, whatever the reason; the wording is the sign-in page's own.
      setState({ kind: "signed-out", message: failureMessage(response.status) });
    } catch { if (epoch === generation.current) setState({ kind: "signed-out", message: failureMessage(null) }); }
    finally {
      const password = formElement.elements.namedItem("password");
      if (password instanceof HTMLInputElement) password.value = "";
      if (signingIn.current === epoch) { signingIn.current = null; setSubmitting(false); }
    }
  }
  async function signOut() {
    if (submitting) return;
    setSubmitting(true); interacted.current = true;
    const samePerson = answerGuard();
    const result = await signOutOfPilot();
    // Someone else may be signed in by now: this answer is not about them, and the busy button may be theirs.
    if (result.kind === "signed-out" || !samePerson()) return;
    setSubmitting(false);
    readController.current?.abort(); generation.current++; setState({ kind: "sign-out-unfinished", message: result.message });
  }
  function choose(context: WorkspaceContext) {
    const href = workspaceHref("/pilot", context);
    if (!requestWorkspaceNavigation(href)) return;
    interacted.current = true;
    router.push(href);
  }
  if (state.kind === "loading") return <HomeLoading />;
  if (state.kind === "signed-out") {
    return (
      <section className={CARD}>
        <h1 className="font-serif text-heading-sm focus-ring" ref={headingRef} tabIndex={-1}>Sign in to Terroir</h1>
        <p className="mt-xs text-control text-ink-soft">Use your email and password.</p>
        <form method="post" className="mt-lg space-y-md" onSubmit={signIn}>
          <label className="block text-body-sm font-medium text-ink" htmlFor="pilot-email">
            Email
            <input className={INPUT} id="pilot-email" name="email" type="email" autoComplete="username" required />
          </label>
          <label className="block text-body-sm font-medium text-ink" htmlFor="pilot-password">
            Password
            <input className={INPUT} id="pilot-password" name="password" type="password" autoComplete="current-password" required />
          </label>
          {state.message ? (
            <p role="alert" className="rounded-lg border border-risk-ink/30 bg-risk-wash px-sm py-xs text-body-sm text-risk-ink">
              {state.message}
            </p>
          ) : null}
          <PressButton className="w-full sm:w-auto" tone="primary" size="lg" type="submit" busy={submitting} disabled={submitting}>
            Sign in
          </PressButton>
        </form>
        <div className="mt-lg grid justify-items-start gap-sm border-t border-rule pt-lg">
          <h2 className="font-serif text-subheading text-ink">New to Terroir?</h2>
          {/* An account that someone makes for themselves can never be given access to a restaurant, so staff must not make one. */}
          <p className="text-control">Join and keep a cellar of your own. For work, use the account your restaurant gives you.</p>
          <Link href={JOIN} className={SECONDARY_LINK}>Join Terroir</Link>
          <p className="mt-sm text-control">Or look round first: how a wine tastes, what goes with it and where it is from.</p>
          <Link href="/pilot/wines" className={SECONDARY_LINK}>Explore wines</Link>
        </div>
      </section>
    );
  }
  if (state.kind === "sign-out-unfinished") {
    return (
      <section className={CARD}>
        <h1 className="font-serif text-heading-sm focus-ring" ref={headingRef} tabIndex={-1}>Sign-out didn’t finish</h1>
        <p role="alert" className="mt-xs text-control text-ink-soft">{state.message}</p>
        <div className="mt-lg flex flex-wrap gap-sm">
          <PressButton tone="primary" busy={submitting} onClick={() => void signOut()}>Sign out</PressButton>
          <PressButton disabled={submitting} onClick={() => void load()}>Go back</PressButton>
        </div>
      </section>
    );
  }
  if (state.kind === "unavailable") {
    return (
      <section className={CARD}>
        <h1 className="font-serif text-heading-sm focus-ring" ref={headingRef} tabIndex={-1}>Your venues are temporarily unavailable</h1>
        <p className="mt-xs text-control text-ink-soft">Nothing has changed. Try again in a moment.</p>
        <PressButton className="mt-lg" onClick={() => { interacted.current = true; void load(); }}>Try again</PressButton>
      </section>
    );
  }
  if (state.kind === "ready" && state.member && state.contexts.length === 0) {
    // The shell takes them there by itself. This is what they see until then, or when it can't.
    return (
      <section className={CARD}>
        <h1 className="font-serif text-heading-sm focus-ring" ref={headingRef} tabIndex={-1}>Finish joining Terroir</h1>
        <p className="mt-xs text-control text-ink-soft">Your account is made. A few answers are still missing.</p>
        <Link href={JOIN} className={cn(SECONDARY_LINK, "mt-lg")}>Finish joining</Link>
      </section>
    );
  }
  if (state.kind === "denied" || (state.kind === "ready" && state.contexts.length === 0)) {
    return (
      <section className={CARD}>
        <h1 className="font-serif text-heading-sm focus-ring" ref={headingRef} tabIndex={-1}>No venue is assigned to you yet</h1>
        <p className="mt-xs text-control text-ink-soft">Ask the person who runs your wine list to give you access, then come back.</p>
        <PressButton className="mt-lg" disabled={submitting} onClick={() => void signOut()}>Sign out</PressButton>
      </section>
    );
  }
  if (state.kind !== "ready") return null;
  return (
    <div className={HOME_FRAME}>
      <WorkspaceHome contexts={state.contexts} current={current} headingRef={headingRef} submitting={submitting} signOut={() => void signOut()} choose={choose} />
    </div>
  );
}
