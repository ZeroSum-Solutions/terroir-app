"use client";

import { useCallback, useEffect, useMemo, useState, useRef, useLayoutEffect, type ReactNode } from "react";
import { isPilotVisibilityCheck } from "@/lib/pilot/navigation-events";
import { WorkspaceAccessContext, createWorkspaceAccess } from "./workspace-access";
import { PressButton } from "@/components/terroir-ui/press-button";
import { sameScope, type CustodyScope } from "@/domains/custody/contract";
import type { StockWorkspace } from "@/domains/custody/stock-read";
import type { AvailabilityReadState } from "@/domains/custody/availability";
import { BatchRecovery } from "./batch-move/batch-recovery";
import { useRetryOnReconnect } from "../shell/connection-notice";
import { StockBrowserPanel } from "./stock-browser";
import { loadStock, loadStockNaming, type FinishedUnread, type StockLoad, type VenueSelection } from "./physical-client-api";

function selectionKey(selection?: VenueSelection): string {
  return selection ? `${selection.businessId}:${selection.venueId}` : "assigned-context";
}
const FINISHED_UNREAD: Record<FinishedUnread, string> = {
  failed: "Stock is up to date, but the finished bottles in your last or saved entries couldn’t be looked up. Your entries are kept. Refresh stock to try again.",
  "too-many": "Stock is up to date, but you have more saved entries on finished bottles than can be looked up at once, so some show without a wine name. Your entries are kept.",
};
/** Stock grew past the cap while this screen was open: what is on it stays, and current stock opens beside it. */
function PagedStockOffer({ actorUserId, scope, pagesKey }: { actorUserId: string; scope: CustodyScope; pagesKey: number }) {
  const [open, setOpen] = useState(false);
  return <section aria-label="Stock past this screen’s limit" className="mb-md space-y-md">
    <p role="status" className="text-control text-ink-soft">This venue now has more stock records than this screen can load at once. You’re seeing the last stock loaded, and it can’t be brought up to date here. Anything you haven’t sent is still here. Browse stock page by page to see what is there now.</p>
    <PressButton aria-expanded={open} onClick={() => setOpen(value => !value)}>{open ? "Close stock pages" : "Browse stock page by page"}</PressButton>
    {open ? <StockBrowserPanel key={pagesKey} actorUserId={actorUserId} scope={scope} /> : null}
  </section>;
}
export function StockWorkspaceLoader({ initialScope, children, preserveOnRefresh = false, namedBottles }: {
  initialScope?: VenueSelection; preserveOnRefresh?: boolean;
  /** Bottles the screen still refers to once finished; stock otherwise lists live bottles only. Keep the function stable. */
  namedBottles?: (data: StockWorkspace) => string[];
  children: (data: StockWorkspace, refresh: () => void, readState: AvailabilityReadState) => ReactNode;
}) {
  const initialKey = selectionKey(initialScope);
  const [choice, setChoice] = useState({ initialKey, selection: initialScope });
  const selection = choice.initialKey === initialKey ? choice.selection : initialScope;
  const requestedKey = selectionKey(selection);
  const [request, setRequest] = useState({ version: 0, sessionEpoch: 0, verifyVisibility: false, pages: 0 });
  /** Stock pages load on their own, so they start over when this screen refreshes or a waiting batch gets its answer. */
  const reloadPages = useCallback(() => setRequest((value) => ({ ...value, pages: value.pages + 1 })), []);
  // A -> B -> A must receive a new response, even if B never finished loading.
  const scopeIdentity = useMemo(() => ({ requestedKey, sessionEpoch: request.sessionEpoch }), [requestedKey, request.sessionEpoch]);
  const requestIdentity = useMemo(() => ({ scopeIdentity, version: request.version }), [scopeIdentity, request.version]);
  const access = useMemo(() => createWorkspaceAccess(scopeIdentity), [scopeIdentity]);
  const asked = useMemo(() => ({ scopeIdentity, ids: new Set<string>() }), [scopeIdentity]).ids;
  const surface = useRef<HTMLDivElement>(null);
  const [resolved, setResolved] = useState<{ identity: typeof requestIdentity; result: StockLoad } | null>(null);
  const [lastLoaded, setLastLoaded] = useState<{ scopeIdentity: typeof scopeIdentity; data: StockWorkspace } | null>(null);
  const refresh = useCallback(() => { access.invalidate(); setRequest((value) => ({ ...value, version: value.version + 1, pages: value.pages + 1 })); }, [access]);
  useEffect(() => {
    // Session refresh hides the prior account immediately, even for the same venue.
    const sessionRefresh = (event: Event) => {
      access.invalidate();
      if (surface.current) { surface.current.hidden = true; surface.current.inert = true; surface.current.setAttribute("aria-hidden", "true"); }
      const visibility = isPilotVisibilityCheck(event);
      setRequest((value) => ({ ...value, version: value.version + 1, sessionEpoch: value.sessionEpoch + (visibility ? 0 : 1), verifyVisibility: visibility }));
    };
    window.addEventListener("terroir:session-changed", sessionRefresh);
    return () => window.removeEventListener("terroir:session-changed", sessionRefresh);
  }, [access]);
  useLayoutEffect(() => () => { access.invalidate(); }, [access]);
  useEffect(() => {
    const epoch = access.generation;
    const controller = new AbortController();
    const load = namedBottles ? loadStockNaming(selection, controller.signal, namedBottles, asked) : loadStock(selection, controller.signal);
    void load.then((result) => {
      if (controller.signal.aborted || epoch !== access.generation) return;
      setResolved({ identity: requestIdentity, result });
      if (result.kind === "loaded") setLastLoaded({ scopeIdentity, data: result.data });
      // This answer names whose stock it is: another account's earlier stock must not stay on screen.
      else if (result.kind === "too-large") setLastLoaded((last) => last && last.data.actorUserId === result.actorUserId && sameScope(last.data.scope, result.scope) ? last : null);
      else if (result.kind !== "unavailable") setLastLoaded(null);
    });
    return () => controller.abort();
  }, [selection, scopeIdentity, requestIdentity, access, namedBottles, asked]);
  const current = resolved?.identity === requestIdentity ? resolved.result : undefined;
  const retained = preserveOnRefresh && lastLoaded?.scopeIdentity === scopeIdentity
    ? lastLoaded.data : undefined;
  /** Neither answer says access changed, so stock already on screen and unsent entries stay. */
  const failed = current?.kind === "unavailable" || current?.kind === "too-large";
  const data = current?.kind === "loaded" ? current.data
    : (!current || failed) ? retained : undefined;
  useRetryOnReconnect(!data && current?.kind === "unavailable", refresh);
  // Stock past the cap is refused only after access is confirmed, so it ends the check as well.
  const hidden = request.verifyVisibility && current?.kind !== "loaded" && current?.kind !== "too-large";
  const currentGeneration = access.generation;
  useLayoutEffect(() => { access.grant(current?.kind === "loaded"); }, [access, current, currentGeneration]);
  const allowed = current?.kind === "loaded";
  const lease = useMemo(() => ({ access, generation: currentGeneration, allowed, hidden }), [access, currentGeneration, allowed, hidden]);
  const finishedUnread = current?.kind === "loaded" ? current.finishedUnread : undefined;
  if (data) {
    const readState = current?.kind === "loaded" ? "current" : failed ? "stale" : "refreshing";
    return <><p role="status" hidden={!hidden}>Checking your access again. Anything you haven’t sent is still here.{failed ? " The check didn’t finish; try again before carrying on." : ""}</p>{hidden && failed ? <PressButton onClick={refresh}>Check access again</PressButton> : null}<div ref={surface} hidden={hidden} inert={hidden} aria-hidden={hidden || undefined} key={`${preserveOnRefresh ? request.sessionEpoch : request.version}:${data.actorUserId}:${data.scope.actorId}:${data.scope.tenantId}:${data.scope.venueId}`}>
      {current?.kind === "too-large" ? <PagedStockOffer actorUserId={current.actorUserId} scope={current.scope} pagesKey={request.pages} />
        : readState !== "current" ? <p role="status" className="text-control text-ink-soft">{readState === "stale" ? "Stock couldn’t refresh. You’re seeing the last stock loaded; refresh before relying on it."
        : "Refreshing stock. You’re seeing the last stock loaded."}</p>
        : finishedUnread ? <p role="status" className="text-control text-ink-soft">{FINISHED_UNREAD[finishedUnread]}</p> : null}
      <WorkspaceAccessContext.Provider value={lease}>{children(data, refresh, readState)}</WorkspaceAccessContext.Provider>
    </div></>;
  }
  if (!current) return <p role="status" className="text-body">Loading stock…</p>;
  if (current.kind === "choices") return <section><h2 className="font-serif text-subheading">Choose a venue</h2><div className="mt-md grid gap-sm">{current.contexts.map((context) => <PressButton key={`${context.businessId}:${context.venueId}`} onClick={() => setChoice({ initialKey, selection: context })}>{context.businessName} · {context.venueName}</PressButton>)}</div></section>;
  if (current.kind === "too-large") return <section className="space-y-md"><p role="status">{current.message}</p><PressButton onClick={refresh}>Try again</PressButton><BatchRecovery actorUserId={current.actorUserId} scope={current.scope} onRecorded={reloadPages} /><StockBrowserPanel key={request.pages} actorUserId={current.actorUserId} scope={current.scope} /></section>;
  return <section><p role="status">{current.kind === "signed-out" ? "Sign in to see stock." : current.kind === "denied" ? "Your account doesn’t have access to this venue." : "Stock couldn’t load right now."}</p><PressButton className="mt-md" onClick={refresh}>Try again</PressButton></section>;
}
