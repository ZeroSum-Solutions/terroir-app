"use client";

import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { PressButton } from "@/components/terroir-ui/press-button";
import { isPilotVisibilityCheck } from "@/lib/pilot/navigation-events";
import { createWorkspaceAccess, useWorkspaceAccess, WorkspaceAccessContext } from "./workspace-access";

/** Recheck a feature grant without reloading or discarding its entered drafts. */
export function FeatureAccessBoundary<T>({ verify, admitted, children, deniedMessage, onDenied }: {
  verify: (signal: AbortSignal) => Promise<T>; admitted: (value: T) => boolean;
  children: (authority: T | undefined) => ReactNode; deniedMessage?: string; onDenied?: () => void;
}) {
  const parentCurrent = useWorkspaceAccess();
  const access = useMemo(() => createWorkspaceAccess(verify), [verify]);
  const [result, setResult] = useState<{ state: "current" | "checking" | "unavailable" | "denied"; authority?: T; purged?: boolean }>({ state: "current" });
  const surface = useRef<HTMLDivElement>(null), controller = useRef<AbortController | null>(null);
  const recheck = useCallback((purge = false) => {
    access.invalidate(); controller.current?.abort();
    if (surface.current) { surface.current.hidden = true; surface.current.inert = true; surface.current.setAttribute("aria-hidden", "true"); }
    const current = new AbortController(), generation = access.generation;
    controller.current = current; setResult(value => ({ ...value, state: "checking", purged: purge || value.purged }));
    void verify(current.signal).then(authority => {
      if (current.signal.aborted || access.generation !== generation) return;
      setResult(admitted(authority) ? { state: "current", authority } : { state: "denied" });
    }).catch(() => {
      if (!current.signal.aborted && access.generation === generation) setResult(value => ({ ...value, state: "unavailable" }));
    });
  }, [access, verify, admitted]);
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
  const lease = useMemo(() => ({ access, generation, allowed, parentCurrent }), [access, generation, allowed, parentCurrent]);
  if (result.state === "denied") return <p role="status">{deniedMessage ?? "Access to this feature is no longer assigned. Previous entered work cannot be reopened in this session."}</p>;
  return <><p role="status" hidden={allowed}>{result.purged ? "Loading scoped feature access…" : "Rechecking feature access. Entered work remains in this tab."}</p>
    {result.state === "unavailable" ? <PressButton onClick={() => recheck()}>Retry feature access</PressButton> : null}
    <div ref={surface} hidden={!allowed} inert={!allowed} aria-hidden={!allowed || undefined}>
      <WorkspaceAccessContext.Provider value={lease}>{result.purged ? null : children(result.authority)}</WorkspaceAccessContext.Provider>
    </div></>;
}
