"use client";

import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { PressButton } from "@/components/terroir-ui/press-button";
import { isPilotVisibilityCheck } from "@/lib/pilot/navigation-events";
import { createWorkspaceAccess, useWorkspaceAccess, useWorkspaceAllowed, WorkspaceAccessContext } from "./workspace-access";

/** Recheck a feature grant without reloading or discarding its entered drafts. */
export function FeatureAccessBoundary<T>({ verify, admitted, children, deniedMessage, onDenied, explain }: {
  verify: (signal: AbortSignal) => Promise<T>; admitted: (value: T) => boolean;
  children: (authority: T | undefined) => ReactNode; deniedMessage?: string; onDenied?: () => void;
  /** Words for a failed check that trying again can't change; no retry is offered. Null keeps the general ones. Must keep its identity. */
  explain?: (error: unknown) => string | null;
}) {
  const parentCurrent = useWorkspaceAccess(), parentAllowed = useWorkspaceAllowed();
  const access = useMemo(() => createWorkspaceAccess(verify), [verify]);
  const [result, setResult] = useState<{ state: "current" | "checking" | "unavailable" | "denied"; authority?: T; purged?: boolean; reason?: string | null }>({ state: "current" });
  const surface = useRef<HTMLDivElement>(null), controller = useRef<AbortController | null>(null);
  const recheck = useCallback((purge = false) => {
    access.invalidate(); controller.current?.abort();
    if (surface.current) { surface.current.hidden = true; surface.current.inert = true; surface.current.setAttribute("aria-hidden", "true"); }
    const current = new AbortController(), generation = access.generation;
    controller.current = current; setResult(value => ({ ...value, state: "checking", purged: purge || value.purged }));
    void verify(current.signal).then(authority => {
      if (current.signal.aborted || access.generation !== generation) return;
      setResult(admitted(authority) ? { state: "current", authority } : { state: "denied" });
    }).catch((error: unknown) => {
      if (!current.signal.aborted && access.generation === generation) setResult(value => ({ ...value, state: "unavailable", reason: explain?.(error) }));
    });
  }, [access, verify, admitted, explain]);
  useEffect(() => {
    const changed = (event: Event) => {
      if (isPilotVisibilityCheck(event)) recheck();
      else recheck(true);
    };
    window.addEventListener("terroir:session-changed", changed);
    return () => { access.invalidate(); controller.current?.abort(); window.removeEventListener("terroir:session-changed", changed); };
  }, [access, recheck]);
  const deniedRef = useRef(onDenied); useLayoutEffect(() => { deniedRef.current = onDenied; }, [onDenied]);
  useEffect(() => { if (result.state === "denied") deniedRef.current?.(); }, [result.state]);
  const allowed = result.state === "current", generation = access.generation;
  useLayoutEffect(() => { access.grant(allowed); }, [access, allowed, generation]);
  const lease = useMemo(() => ({ access, generation, allowed, parentCurrent, parentAllowed }), [access, generation, allowed, parentCurrent, parentAllowed]);
  if (result.state === "denied") return <p role="status">{deniedMessage ?? "You no longer have access to this. Anything entered before can’t be reopened here."}</p>;
  const status = result.state === "unavailable" ? result.reason ?? "Your access couldn’t be checked." : result.purged ? "Checking your access…" : "Checking your access again.";
  return <><p role="status" hidden={allowed}>{result.purged ? status : `${status} Anything you haven’t sent is still here.`}</p>
    {result.state === "unavailable" && !result.reason ? <PressButton onClick={() => recheck()}>Retry feature access</PressButton> : null}
    <div ref={surface} hidden={!allowed} inert={!allowed} aria-hidden={!allowed || undefined}>
      <WorkspaceAccessContext.Provider value={lease}>{result.purged ? null : children(result.authority)}</WorkspaceAccessContext.Provider>
    </div></>;
}
