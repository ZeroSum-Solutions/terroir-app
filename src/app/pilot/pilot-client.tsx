"use client";

import { useRouter } from "next/navigation";
import { type FormEvent, useCallback, useEffect, useRef, useState } from "react";
import { workspacesSchema, workspaceKey, type WorkspaceContext } from "@/domains/personas/workspace-context";
import { announcePilotSessionChange, requestWorkspaceNavigation } from "@/lib/pilot/navigation-events";
import { WorkspaceHome } from "./home/workspace-home";
import { PressButton } from "@/components/terroir-ui/press-button";

type ViewState = { kind: "loading" | "denied" | "unavailable" } | { kind: "signed-out"; message?: string } | { kind: "ready"; contexts: WorkspaceContext[] };
const INPUT = "mt-xs min-h-12 w-full rounded-[14px] border border-edge bg-surface px-md text-base text-ink focus-ring";

export function PilotClient() {
  const router = useRouter();
  const [state, setState] = useState<ViewState>({ kind: "loading" });
  const [submitting, setSubmitting] = useState(false);
  const [selection, setSelection] = useState<string | null>(null);
  const headingRef = useRef<HTMLHeadingElement>(null);
  const generation = useRef(0);
  const readController = useRef<AbortController | null>(null);
  const interacted = useRef(false);
  const load = useCallback(async () => {
    const epoch = ++generation.current;
    readController.current?.abort(); const controller = new AbortController(); readController.current = controller;
    setState({ kind: "loading" }); setSelection(null);
    try {
      const response = await fetch("/api/pilot/workspaces", { cache: "no-store", signal: controller.signal });
      const parsed = response.ok ? workspacesSchema.safeParse(await response.json().catch(() => null)) : null;
      if (epoch !== generation.current) return;
      setState(response.status === 401 ? { kind: "signed-out" } : response.status === 403 ? { kind: "denied" } : response.ok && parsed?.success ? { kind: "ready", contexts: parsed.data.contexts } : { kind: "unavailable" });
    } catch { if (epoch === generation.current) setState({ kind: "unavailable" }); }
  }, []);
  useEffect(() => {
    const requests = generation; const controller = readController; let active = true;
    queueMicrotask(() => { if (active) void load(); });
    const changed = () => { void load(); };
    window.addEventListener("terroir:session-changed", changed);
    return () => { active = false; requests.current++; controller.current?.abort(); window.removeEventListener("terroir:session-changed", changed); };
  }, [load]);
  useEffect(() => { if (interacted.current) headingRef.current?.focus(); }, [state.kind, selection]);

  async function signIn(event: FormEvent<HTMLFormElement>) {
    event.preventDefault(); readController.current?.abort(); const epoch = ++generation.current; interacted.current = true;
    const formElement = event.currentTarget; const form = new FormData(formElement); setSubmitting(true);
    try {
      const response = await fetch("/api/pilot/session", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ email: form.get("email"), password: form.get("password") }) });
      formElement.reset();
      if (response.ok) {
        const current = epoch === generation.current;
        announcePilotSessionChange();
        if (current && requestWorkspaceNavigation("/pilot/start")) router.push("/pilot/start");
        return;
      }
      if (epoch !== generation.current) return;
      if (response.status === 401 || response.status === 400) setState({ kind: "signed-out", message: "Email or password was not recognized." });
      else if (!response.ok) setState({ kind: "unavailable" });

    } catch { if (epoch === generation.current) setState({ kind: "unavailable" }); }
    finally { setSubmitting(false); }
  }
  async function signOut() {
    if (!requestWorkspaceNavigation("sign-out")) return;
    readController.current?.abort(); const epoch = ++generation.current; setState({ kind: "loading" }); setSelection(null); setSubmitting(true); interacted.current = true;
    try {
      const response = await fetch("/api/pilot/session", { method: "DELETE" });
      if (response.ok) { announcePilotSessionChange(); return; }
      if (epoch === generation.current) setState({ kind: "unavailable" });
    } catch { if (epoch === generation.current) setState({ kind: "unavailable" }); }
    finally { setSubmitting(false); }
  }
  if (state.kind === "loading") return <p role="status" className="text-control text-ink-soft">Checking your workspaces…</p>;
  if (state.kind === "signed-out") return <section className="rounded-card border border-edge bg-surface p-lg"><h2 className="font-serif text-heading-sm focus-ring" ref={headingRef} tabIndex={-1}>Sign in to Terroir</h2><p className="mt-xs text-control text-ink-soft">Use the pilot account assigned to you.</p><form className="mt-lg space-y-md" onSubmit={signIn}><label className="block" htmlFor="pilot-email">Email<input className={INPUT} id="pilot-email" name="email" type="email" autoComplete="username" required /></label><label className="block" htmlFor="pilot-password">Password<input className={INPUT} id="pilot-password" name="password" type="password" autoComplete="current-password" required /></label>{state.message && <p role="alert" className="text-risk-ink">{state.message}</p>}<PressButton tone="primary" type="submit" busy={submitting} disabled={submitting}>Sign in</PressButton></form></section>;
  if (state.kind === "unavailable") return <section className="rounded-card border border-edge p-lg"><h2 className="font-serif text-heading-sm focus-ring" ref={headingRef} tabIndex={-1}>Your workspaces are temporarily unavailable</h2><p className="mt-xs text-control text-ink-soft">Retry to check your current account access.</p><PressButton className="mt-md" onClick={() => { interacted.current = true; void load(); }}>Try again</PressButton></section>;
  if (state.kind === "denied" || (state.kind === "ready" && state.contexts.length === 0)) return <section className="rounded-card border border-edge p-lg"><h2 className="font-serif text-heading-sm focus-ring" ref={headingRef} tabIndex={-1}>No workspace is assigned</h2><p className="mt-xs text-control text-ink-soft">This account has no available wine workspace.</p><PressButton className="mt-md" disabled={submitting} onClick={() => void signOut()}>Sign out</PressButton></section>;
  if (state.kind !== "ready") return null;
  const current = state.contexts.find(c => workspaceKey(c) === selection) ?? (state.contexts.length === 1 ? state.contexts[0] : null);
  return <WorkspaceHome contexts={state.contexts} current={current} headingRef={headingRef} submitting={submitting} signOut={() => void signOut()} choose={(context) => { if (requestWorkspaceNavigation(`home:${workspaceKey(context)}`)) { interacted.current = true; setSelection(workspaceKey(context)); } }} />;
}
