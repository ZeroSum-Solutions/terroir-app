"use client";

import { useEffect, useMemo, useState } from "react";
import { ActionIsland } from "@/components/terroir-ui/action-island";
import { PressButton } from "@/components/terroir-ui/press-button";
import { sameScope, type CustodyScope } from "@/domains/custody/contract";
import { parseHistoricalBottlePage, type HistoricalBottlePage, type HistoricalBottleSummary } from "@/domains/custody/bottle-history-catalog";
import { BottleHistory } from "./bottle-history";
import { scopeQuery } from "./physical-client-api";

const INACTIVE_CONTROL = "aria-disabled:cursor-not-allowed aria-disabled:border-rule aria-disabled:bg-surface aria-disabled:text-ink-disabled";

export function HistoricalBottleBrowser(props: { actorUserId: string; scope: CustodyScope }) {
  const { actorUserId, scope: { actorId, tenantId, venueId } } = props;
  return <ActionIsland key={`${actorUserId}:${actorId}:${tenantId}:${venueId}`} label="Browse bottle history" title="Find an exact bottle’s history">
    <HistoricalBottleList {...props} />
  </ActionIsland>;
}

function HistoricalBottleList({ actorUserId, scope }: { actorUserId: string; scope: CustodyScope }) {
  const { actorId, tenantId, venueId } = scope;
  const [cursors, setCursors] = useState<(string | null)[]>([null]);
  const [revision, setRevision] = useState(0);
  const [sessionEpoch, setSessionEpoch] = useState(0);
  const after = cursors[cursors.length - 1];
  const identity = useMemo(() => ({ actorUserId, actorId, tenantId, venueId, after, revision, sessionEpoch }),
    [actorUserId, actorId, tenantId, venueId, after, revision, sessionEpoch]);
  const [resolved, setResolved] = useState<{ identity: typeof identity; kind: "loaded"; page: HistoricalBottlePage }
    | { identity: typeof identity; kind: "denied" | "unavailable" } | null>(null);
  const [selected, setSelected] = useState<{ identity: typeof identity; bottle: HistoricalBottleSummary } | null>(null);
  useEffect(() => {
    const invalidate = () => { setCursors([null]); setSessionEpoch(epoch => epoch + 1); };
    window.addEventListener("terroir:session-changed", invalidate);
    return () => window.removeEventListener("terroir:session-changed", invalidate);
  }, []);
  useEffect(() => {
    const controller = new AbortController();
    void (async () => {
      try {
        const response = await fetch(`/api/pilot/physical/history/bottles${scopeQuery({ businessId: tenantId, venueId })}${after ? `&after=${encodeURIComponent(after)}` : ""}`,
          { cache: "no-store", signal: controller.signal });
        if (controller.signal.aborted) return;
        if (response.status === 401 || response.status === 403) { setResolved({ identity, kind: "denied" }); return; }
        if (!response.ok) throw new Error("history_unavailable");
        const page = parseHistoricalBottlePage(await response.json());
        if (controller.signal.aborted) return;
        if (page.actorUserId !== actorUserId || !sameScope(page.scope, { actorId, tenantId, venueId }) || page.after !== after) throw new Error("history_scope_changed");
        setResolved({ identity, kind: "loaded", page });
      } catch { if (!controller.signal.aborted) setResolved({ identity, kind: "unavailable" }); }
    })();
    return () => controller.abort();
  }, [actorUserId, actorId, tenantId, venueId, after, identity]);
  const state = resolved?.identity === identity ? resolved : null;
  const page = state?.kind === "loaded" ? state.page : null;
  const chosen = selected?.identity === identity ? selected.bottle : null;
  function refresh() { setCursors([null]); setRevision(value => value + 1); }
  return <section aria-label="Historical bottle discovery" className="min-w-0 space-y-md">
    <p className="text-control text-ink-soft">Browse all bottle states, including closed and retired bottles. This list does not change service selection, stock or retained work.</p>
    <PressButton className={INACTIVE_CONTROL} aria-disabled={!state} onClick={() => { if (state) refresh(); }}>Refresh bottle list</PressButton>
    {!state ? <p role="status" className="text-control">Loading authenticated bottle identities…</p> : null}
    {state?.kind === "denied" ? <p role="status" className="text-control text-risk-ink">Bottle history access is no longer assigned. Previous identities and history are hidden.</p> : null}
    {state?.kind === "unavailable" ? <p role="status" className="text-control text-risk-ink">Bottle identities are unavailable. Refresh the bottle list to try again.</p> : null}
    {page ? <>
      <p role="status" className="text-control text-ink-soft">{page.bottles.length ? `${page.bottles.length} bottle identities on this page.` : after ? "No later bottle identities observed. Previous pages remain available." : "No bottle identities observed in this venue."}</p>
      <p className="break-words text-control text-grey">Observed across {page.observation.startedAt} to {page.observation.completedAt}. Records can change between pages.</p>
      <ul aria-label="Bottles available for history" className="grid gap-sm">
        {page.bottles.map(row => <li key={row.bottleId} className="min-w-0 rounded-card border border-edge p-sm">
          <p className="break-words font-serif text-subheading">{row.identity.wineName}</p>
          <p className="break-words text-control">{row.identity.producerName} · {row.identity.vintageKind === "non_vintage" ? "NV" : row.identity.vintageYear ?? "Vintage unknown"} · {row.identity.volumeMl} ml</p>
          <p className="text-control text-ink-soft">{row.status}{row.retired ? " · retired" : ""}</p>
          <p className="break-all text-control">Physical bottle <span className="font-mono">{row.bottleId}</span></p>
          <details className="text-control"><summary className="min-h-11 cursor-pointer py-sm focus-ring">Exact package, lot and location IDs</summary>
            <p className="break-all font-mono">Package {row.identity.packageId}<br />Lot {row.lotId}<br />Location {row.custodyLocationId}</p>
          </details>
          <PressButton className="mt-sm max-w-full whitespace-normal"
            aria-label={`Inspect bottle history · ${row.bottleId.slice(-8)} (physical bottle ${row.bottleId})`}
            onClick={() => setSelected({ identity, bottle: row })}>Inspect bottle history · {row.bottleId.slice(-8)}</PressButton>
          {chosen?.bottleId === row.bottleId ? <div className="mt-md"><BottleHistory key={`${sessionEpoch}:${row.bottleId}`} actorUserId={actorUserId} scope={scope} bottleId={row.bottleId} readOnly /></div> : null}
        </li>)}
      </ul>
    </> : null}
    {/* Only static controls persist during reads; obsolete private identities stay hidden.
        aria-disabled + guarded handlers keep keyboard focus through loading and page edges. */}
    <nav aria-label="Bottle history pages" aria-busy={!state} className="flex flex-wrap gap-sm">
      <PressButton className={INACTIVE_CONTROL} aria-disabled={!state || cursors.length === 1}
        onClick={() => { if (state && cursors.length > 1) setCursors(values => values.slice(0, -1)); }}>Previous bottle page</PressButton>
      <PressButton className={INACTIVE_CONTROL} aria-disabled={!page?.nextAfter}
        onClick={() => { if (page?.nextAfter) setCursors(values => [...values, page.nextAfter]); }}>Next bottle page</PressButton>
    </nav>
  </section>;
}
