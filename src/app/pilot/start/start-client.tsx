"use client";

import { PRIMARY } from "../receiving/receiving-styles";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { useEffect, useState } from "react";
import { PersonaOnboarding } from "@/components/terroir-ui/persona-onboarding";
import { PERSONA_MODES, readPreference, savePreference, type PersonaPreference } from "@/domains/personas/preferences";
import { selectedWorkspace, workspacesSchema, workspaceHref, workspaceKey, type WorkspaceContext } from "@/domains/personas/workspace-context";
import { preferredWorkspace, usablePreference } from "@/domains/personas/workspace-start";
import { requestWorkspaceNavigation } from "@/lib/pilot/navigation-events";
import { readFetch } from "@/lib/pilot/read-fetch";

type State = { kind: "ready"; contexts: WorkspaceContext[]; initial: PersonaPreference | null; revision: number } | { kind: "loading" | "signed-out" | "unavailable" };

const HEADING = "font-serif text-heading font-extrabold text-balance text-ink";

export function StartLoading() {
  return <section><h1 className={HEADING}>What brings you here?</h1><p role="status" className="mt-md">Loading your workspaces…</p></section>;
}

export function StartClient() {
  const params = useSearchParams();
  const router = useRouter();
  const [state, setState] = useState<State>({ kind: "loading" });
  const [sessionRevision, setSessionRevision] = useState(0);
  const [result, setResult] = useState<{ workspace: string; message: string; href: string } | null>(null);
  const [arrived, setArrived] = useState(false);
  useEffect(() => {
    const changed = () => {
      setState({ kind: "loading" });
      setResult(null);
      setSessionRevision((value) => value + 1);
    };
    window.addEventListener("terroir:session-changed", changed);
    return () => window.removeEventListener("terroir:session-changed", changed);
  }, []);
  useEffect(() => {
    const controller = new AbortController();
    void readFetch("/api/pilot/workspaces", { cache: "no-store", signal: controller.signal }).then(async (response) => {
      if (controller.signal.aborted) return;
      if (response.status === 401) { setState({ kind: "signed-out" }); return; }
      const data = workspacesSchema.safeParse(await response.json().catch(() => null));
      if (controller.signal.aborted) return;
      let initial: PersonaPreference | null = null;
      try { initial = readPreference(localStorage); } catch { /* Storage is optional for presentation. */ }
      setState(response.ok && data.success ? { kind: "ready", contexts: data.data.contexts, initial, revision: sessionRevision } : { kind: "unavailable" });
    }).catch(() => { if (!controller.signal.aborted) setState({ kind: "unavailable" }); });
    return () => controller.abort();
  }, [sessionRevision]);
  if (state.kind === "loading" || (state.kind === "ready" && state.revision !== sessionRevision)) return <StartLoading />;
  if (state.kind === "signed-out") return <section><h1 className={HEADING}>Sign in first</h1><p className="mt-md">Start by <Link href="/pilot" className="inline-flex min-h-11 items-center underline focus-ring">signing in</Link>.</p></section>;
  if (state.kind !== "ready") return <section><h1 className={HEADING}>Your workspaces didn’t load</h1><p role="alert" className="mt-md">Reload to try again.</p></section>;
  const selected = selectedWorkspace(state.contexts, params);
  if (!selected) return <section><h1 className={HEADING}>Choose a workspace first</h1><div className="mt-md flex flex-wrap gap-sm">{state.contexts.map((context) => <Link className="inline-flex min-h-11 items-center rounded-pill border border-rule px-md focus-ring" key={workspaceKey(context)} href={workspaceHref("/pilot/start", context)} onClick={(event) => { if (requestWorkspaceNavigation(workspaceHref("/pilot/start", context))) setArrived(true); else event.preventDefault(); }}>{context.tenantName}{context.kind === "business" ? ` · ${context.venueName}` : " · Personal"}</Link>)}</div>{state.contexts.length === 0 ? <p className="mt-md">No workspace is assigned to this account.</p> : null}</section>;
  if (result?.workspace === workspaceKey(selected)) return <section><h1 className={HEADING}>Before you go on</h1><p role="status" className="mt-md">{result.message}</p><Link href={result.href} onClick={(event) => { if (!requestWorkspaceNavigation(result.href)) event.preventDefault(); }} className={`mt-md inline-flex items-center ${PRIMARY}`}>Open available view</Link></section>;
  // Service belongs to a venue, and a collection only to a personal workspace that can open one.
  const modes = PERSONA_MODES.filter((mode) => mode === "service" ? selected.kind === "business" : mode !== "collector" || (selected.kind === "personal" && selected.capabilities.collection));
  // Someone who only counts opens Count anyway.
  const may = selected.capabilities, counting = selected.kind === "business" && may.count && (may.service || may.receive || may.correct);
  return <PersonaOnboarding key={workspaceKey(selected)} modes={modes} counting={counting} arrived={arrived} initial={state.initial} onComplete={(chosen) => {
    const preference = usablePreference(chosen, selected);
    let saved = false;
    try { saved = savePreference(localStorage, preference); } catch { /* Keep the confirmed choice for this visit. */ }
    const destination = preferredWorkspace(preference, selected);
    const href = workspaceHref(destination.path, selected);
    if (destination.notice || !saved) {
      const kept = saved ? "Your choice is saved." : "This browser couldn’t save your choice, so it lasts for this visit only.";
      setResult({ workspace: workspaceKey(selected), message: destination.notice ? `${kept} ${destination.notice}` : kept, href }); return;
    }
    if (requestWorkspaceNavigation(href)) router.push(href);
    else setResult({ workspace: workspaceKey(selected), message: "Your current draft could not be retained. Resolve it before opening another view.", href });
  }} />;
}
