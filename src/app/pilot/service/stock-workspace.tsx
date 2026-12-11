"use client";

import { useCallback, useEffect, useMemo, useState, useRef, useLayoutEffect, type ReactNode } from "react";
import { isPilotVisibilityCheck } from "@/lib/pilot/navigation-events";
import { WorkspaceAccessContext, createWorkspaceAccess } from "./workspace-access";
import { PressButton } from "@/components/terroir-ui/press-button";
import type { StockWorkspace } from "@/domains/custody/stock-read";
import type { AvailabilityReadState } from "@/domains/custody/availability";
import { loadStock, type StockLoad, type VenueSelection } from "./physical-client-api";

function selectionKey(selection?: VenueSelection): string {
  return selection ? `${selection.businessId}:${selection.venueId}` : "assigned-context";
}
export function StockWorkspaceLoader({ initialScope, children, preserveOnRefresh = false }: {
  initialScope?: VenueSelection; preserveOnRefresh?: boolean;
  children: (data: StockWorkspace, refresh: () => void, readState: AvailabilityReadState) => ReactNode;
}) {
  const initialKey = selectionKey(initialScope);
  const [choice, setChoice] = useState({ initialKey, selection: initialScope });
  const selection = choice.initialKey === initialKey ? choice.selection : initialScope;
  const requestedKey = selectionKey(selection);
  const [request, setRequest] = useState({ version: 0, sessionEpoch: 0, verifyVisibility: false });
  // A -> B -> A must receive a new response, even if B never finished loading.
  const scopeIdentity = useMemo(() => ({ requestedKey, sessionEpoch: request.sessionEpoch }), [requestedKey, request.sessionEpoch]);
  const requestIdentity = useMemo(() => ({ scopeIdentity, version: request.version }), [scopeIdentity, request.version]);
  const access = useMemo(() => createWorkspaceAccess(scopeIdentity), [scopeIdentity]);
  const surface = useRef<HTMLDivElement>(null);
  const [resolved, setResolved] = useState<{ identity: typeof requestIdentity; result: StockLoad } | null>(null);
  const [lastLoaded, setLastLoaded] = useState<{ scopeIdentity: typeof scopeIdentity; data: StockWorkspace } | null>(null);
  const refresh = useCallback(() => { access.invalidate(); setRequest((value) => ({ ...value, version: value.version + 1 })); }, [access]);
  useEffect(() => {
    // Session refresh hides the prior account immediately, even for the same venue.
    const sessionRefresh = (event: Event) => {
      access.invalidate();
      if (surface.current) { surface.current.hidden = true; surface.current.inert = true; surface.current.setAttribute("aria-hidden", "true"); }
      const visibility = isPilotVisibilityCheck(event);
      setRequest((value) => ({ version: value.version + 1, sessionEpoch: value.sessionEpoch + (visibility ? 0 : 1), verifyVisibility: visibility }));
    };
    window.addEventListener("terroir:session-changed", sessionRefresh);
    return () => window.removeEventListener("terroir:session-changed", sessionRefresh);
  }, [access]);
  useLayoutEffect(() => () => { access.invalidate(); }, [access]);
  useEffect(() => {
    const epoch = access.generation;
    const controller = new AbortController();
    void loadStock(selection, controller.signal).then((result) => {
      if (controller.signal.aborted || epoch !== access.generation) return;
      setResolved({ identity: requestIdentity, result });
      if (result.kind === "loaded") setLastLoaded({ scopeIdentity, data: result.data });
      else if (result.kind !== "unavailable") setLastLoaded(null);
    });
    return () => controller.abort();
  }, [selection, scopeIdentity, requestIdentity, access]);
  const current = resolved?.identity === requestIdentity ? resolved.result : undefined;
  const retained = preserveOnRefresh && lastLoaded?.scopeIdentity === scopeIdentity
    ? lastLoaded.data : undefined;
  const data = current?.kind === "loaded" ? current.data
    : (!current || current.kind === "unavailable") ? retained : undefined;
  const hidden = request.verifyVisibility && current?.kind !== "loaded";
  const currentGeneration = access.generation;
  useLayoutEffect(() => { access.grant(current?.kind === "loaded"); }, [access, current, currentGeneration]);
  const allowed = current?.kind === "loaded";
  const lease = useMemo(() => ({ access, generation: currentGeneration, allowed }), [access, currentGeneration, allowed]);
  if (data) {
    const readState = current?.kind === "loaded" ? "current" : current?.kind === "unavailable" ? "stale" : "refreshing";
    return <><p role="status" hidden={!hidden}>Rechecking authorized venue access. Your unsaved work remains in this tab.{current?.kind === "unavailable" ? " Access check unavailable; retry before continuing." : ""}</p>{hidden && current?.kind === "unavailable" ? <PressButton onClick={refresh}>Retry access check</PressButton> : null}<div ref={surface} hidden={hidden} inert={hidden} aria-hidden={hidden || undefined} key={`${preserveOnRefresh ? request.sessionEpoch : request.version}:${data.actorUserId}:${data.scope.actorId}:${data.scope.tenantId}:${data.scope.venueId}`}>
      {readState !== "current" ? <p role="status" className="text-control text-ink-soft">{readState === "stale"
        ? "Stock refresh unavailable. Previous observations remain visible; refresh before relying on these quantities."
        : "Refreshing authorized stock. Previous observations remain visible."}</p> : null}
      <WorkspaceAccessContext.Provider value={lease}>{children(data, refresh, readState)}</WorkspaceAccessContext.Provider>
    </div></>;
  }
  if (!current) return <p role="status" className="text-body">Loading authorized venue stock…</p>;
  if (current.kind === "choices") return <section><h2 className="font-serif text-subheading">Choose an assigned venue</h2><div className="mt-md grid gap-sm">{current.contexts.map((context) => <PressButton key={`${context.businessId}:${context.venueId}`} onClick={() => setChoice({ initialKey, selection: context })}>{context.businessName} · {context.venueName}</PressButton>)}</div></section>;
  return <section><p role="status">{current.kind === "signed-out" ? "Sign in from the pilot workspace to view stock." : current.kind === "denied" ? "Access is not assigned to this venue." : "Stock is temporarily unavailable."}</p><PressButton className="mt-md" onClick={refresh}>Retry stock read</PressButton></section>;
}
