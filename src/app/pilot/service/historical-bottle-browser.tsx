"use client";

import { useEffect, useMemo, useState } from "react";
import { ActionIsland } from "@/components/terroir-ui/action-island";
import { PressButton } from "@/components/terroir-ui/press-button";
import { sameScope, type CustodyScope } from "@/domains/custody/contract";
import { parseHistoricalBottlePage, type HistoricalBottlePage, type HistoricalBottleSummary } from "@/domains/custody/bottle-history-catalog";
import { readFetch } from "@/lib/pilot/read-fetch";
import { BottleHistory } from "./bottle-history";
import { bottleStatusWord, plural, refsFor, timeInSentence, vintageWord } from "./service-words";
import { scopeQuery } from "./physical-client-api";

const INACTIVE_CONTROL = "aria-disabled:cursor-not-allowed aria-disabled:border-rule aria-disabled:bg-surface aria-disabled:text-ink-disabled";

/** `onChoose` puts a finished bottle back on its Service card, the only place an entry can be undone. */
type BrowserProps = { actorUserId: string; scope: CustodyScope; onChoose?: (bottleId: string) => void; /** Changes when an entry is confirmed here, so the list is read again. */ stockRevision?: string | null };

export function HistoricalBottleBrowser(props: BrowserProps) {
  const { actorUserId, scope: { actorId, tenantId, venueId } } = props;
  return <ActionIsland key={`${actorUserId}:${actorId}:${tenantId}:${venueId}`} label="Past bottles and their history" hint="Find a bottle again and see each pour, waste entry and correction." title="Every bottle here, including finished ones">
    <HistoricalBottleList {...props} />
  </ActionIsland>;
}

function HistoricalBottleList({ actorUserId, scope, onChoose, stockRevision = null }: BrowserProps) {
  const { actorId, tenantId, venueId } = scope;
  const [cursors, setCursors] = useState<(string | null)[]>([null]);
  const [revision, setRevision] = useState(0);
  const [sessionEpoch, setSessionEpoch] = useState(0);
  const after = cursors[cursors.length - 1];
  const identity = useMemo(() => ({ actorUserId, actorId, tenantId, venueId, after, revision, stockRevision, sessionEpoch }),
    [actorUserId, actorId, tenantId, venueId, after, revision, stockRevision, sessionEpoch]);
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
        const response = await readFetch(`/api/pilot/physical/history/bottles${scopeQuery({ businessId: tenantId, venueId })}${after ? `&after=${encodeURIComponent(after)}` : ""}`,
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
  const bottleRef = refsFor(page?.bottles.map(row => row.bottleId) ?? []);
  const chosen = selected?.identity === identity ? selected.bottle : null;
  function refresh() { setCursors([null]); setRevision(value => value + 1); }
  return <section aria-label="Past bottles" className="min-w-0 space-y-md">
    <p className="text-control text-ink-soft">Look up any bottle, including finished ones. Looking doesn’t change stock, the bottle you chose or any unsent entry.</p>
    <PressButton className={INACTIVE_CONTROL} aria-disabled={!state} onClick={() => { if (state) refresh(); }}>Refresh list</PressButton>
    {!state ? <p role="status" className="text-control">Loading bottles…</p> : null}
    {state?.kind === "denied" ? <p role="status" className="text-control text-risk-ink">You no longer have access to this list, so it is hidden.</p> : null}
    {state?.kind === "unavailable" ? <p role="status" className="text-control text-risk-ink">The bottle list couldn’t load. Refresh the list to try again.</p> : null}
    {page ? <>
      <p role="status" className="text-control text-ink-soft">{page.bottles.length ? `${plural(page.bottles.length, "bottle")} on this page.` : after ? "No more bottles. Earlier pages are still there." : "No bottles recorded here yet."}</p>
      <p className="break-words text-control text-grey">Loaded <time dateTime={page.observation.completedAt}>{timeInSentence(page.observation.completedAt)}</time>. Bottles can change between pages.</p>
      <ul aria-label="Bottles with history" className="grid gap-sm">
        {page.bottles.map(row => <li key={row.bottleId} className="min-w-0 rounded-card border border-rule p-sm">
          <p className="break-words font-serif text-subheading">{row.identity.wineName}</p>
          <p className="break-words text-control">{row.identity.producerName} · {vintageWord(row.identity)} · {row.identity.volumeMl} ml</p>
          <p className="text-control text-ink-soft">{bottleStatusWord(row.status)}{row.retired ? " · no longer in stock" : ""} · bottle <span className="font-mono">{bottleRef(row.bottleId)}</span></p>
          <div className="mt-sm flex flex-wrap gap-sm"><PressButton className="max-w-full whitespace-normal"
            aria-label={`Show history: ${row.identity.wineName}, bottle ${bottleRef(row.bottleId)}`}
            onClick={() => setSelected({ identity, bottle: row })}>Show history</PressButton>
          {onChoose && row.status === "closed" && !row.retired ? <PressButton className="max-w-full whitespace-normal"
            aria-label={`Open in Service: ${row.identity.wineName}, bottle ${bottleRef(row.bottleId)}`}
            onClick={() => onChoose(row.bottleId)}>Open in Service</PressButton> : null}</div>
          {chosen?.bottleId === row.bottleId ? <div className="mt-md"><BottleHistory key={`${sessionEpoch}:${row.bottleId}`} actorUserId={actorUserId} scope={scope} bottleId={row.bottleId} readOnly /></div> : null}
        </li>)}
      </ul>
    </> : null}
    {/* Only static controls persist during reads; obsolete private identities stay hidden.
        aria-disabled + guarded handlers keep keyboard focus through loading and page edges. */}
    <nav aria-label="Bottle history pages" aria-busy={!state} className="flex flex-wrap gap-sm">
      <PressButton className={INACTIVE_CONTROL} aria-disabled={!state || cursors.length === 1}
        onClick={() => { if (state && cursors.length > 1) setCursors(values => values.slice(0, -1)); }}>Previous page</PressButton>
      <PressButton className={INACTIVE_CONTROL} aria-disabled={!page?.nextAfter}
        onClick={() => { if (page?.nextAfter) setCursors(values => [...values, page.nextAfter]); }}>Next page</PressButton>
    </nav>
  </section>;
}
