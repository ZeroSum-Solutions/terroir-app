"use client";
import Link from "next/link";
import { useCallback, useEffect, useRef, useState } from "react";

import { PressButton } from "@/components/terroir-ui/press-button";
import type { CountProposalView, ProposalView } from "@/domains/agents";
import { AdvisorySection } from "./advisory/advisory-section";
import { useBrief } from "./advisory/use-brief";
import { OpenedNote, sameId } from "./opened-proposal";
import { scopeQuery, type VenueSelection } from "./today-api";
import { useRetryOnReconnect } from "../shell/connection-notice";
import { TodayInbox, type CountProposalItem } from "./today-inbox";
import { useVenueCapabilities } from "./today-access";
import { keepOpenedItems, keepShownCards, loadToday, sameVenue, type TodayLoad } from "./today-load";
import { TodayEmpty, TodaySummary, summaryText } from "./today-summary";

/** True when a card came back decided or undone. Opening its details also returns it, with nothing changed. */
function hasMoved(items: readonly (ProposalView | CountProposalItem)[] | undefined, next: ProposalView | CountProposalView): boolean {
  const before = items?.find((item) => item.id === next.id);
  return before !== undefined && (before.status !== next.status || before.undoState !== next.undoState);
}

/** Today at one venue: what needs a decision, what is worth a look, then what happened recently. `openedId` is one a link asked for. */
export function TodayClient({ initialScope, openedId }: { initialScope?: VenueSelection; openedId?: string }) {
  const businessId = initialScope?.businessId;
  const venueId = initialScope?.venueId;
  const scopeKey = businessId && venueId ? `${businessId}:${venueId}` : "";

  const [sessionEpoch, setSessionEpoch] = useState(0);
  const [attempt, setAttempt] = useState(0);
  const [state, setState] = useState<{ scopeKey: string; sessionEpoch: number; load: TodayLoad } | null>(null);
  const activeScopeRef = useRef<VenueSelection | null>(initialScope ?? null);

  useEffect(() => {
    const onSessionChanged = () => setSessionEpoch((n) => n + 1);
    const onProposalChanged = (event: Event) => {
      const detail = (event as CustomEvent<{ businessId?: string; venueId?: string } | null>).detail;
      if (detail?.businessId && detail?.venueId && activeScopeRef.current && !sameVenue(activeScopeRef.current, detail)) {
        return;
      }
      setAttempt((n) => n + 1);
    };
    window.addEventListener("terroir:session-changed", onSessionChanged);
    window.addEventListener("terroir:proposal-changed", onProposalChanged);
    return () => {
      window.removeEventListener("terroir:session-changed", onSessionChanged);
      window.removeEventListener("terroir:proposal-changed", onProposalChanged);
    };
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    const selection = businessId && venueId ? { businessId, venueId } : undefined;
    loadToday(selection, openedId, controller.signal).then(
      (next) => {
        if (controller.signal.aborted) return;
        setState((shown) => ({
          scopeKey, sessionEpoch,
          load: keepShownCards(shown?.scopeKey === scopeKey && shown.sessionEpoch === sessionEpoch ? shown.load : null, next),
        }));
      },
      () => undefined,
    );
    return () => controller.abort();
  }, [businessId, venueId, scopeKey, openedId, sessionEpoch, attempt]);

  const load = state && state.scopeKey === scopeKey && state.sessionEpoch === sessionEpoch ? state.load : null;
  useEffect(() => {
    activeScopeRef.current = load?.kind === "loaded" ? load.scope : businessId && venueId ? { businessId, venueId } : null;
  }, [load, businessId, venueId]);
  // Read alongside the proposals when the venue is in the address, so actions never appear and then vanish.
  const access = useVenueCapabilities(load?.kind === "loaded" ? load.scope : initialScope ?? null, sessionEpoch);
  const capabilities = access.kind === "known" ? access.value : null;
  // Its own read: advice that is slow or down never holds up a decision.
  const { brief, retry: retryBrief } = useBrief(load?.kind === "loaded" ? load.scope : initialScope ?? null, sessionEpoch, attempt);

  const proposals = load?.kind === "loaded" ? load.proposals : undefined;
  const countProposals = load?.kind === "loaded" ? load.countProposals : undefined;
  const refresh = useCallback(() => setAttempt((n) => n + 1), []);
  // One decision can change others: a confirmed count blocks a receipt's undo, and advice rests on both. So everything
  // is read again after one. That also drops a read begun before it, which would put the old state back.
  const replace = useCallback((next: ProposalView) => {
    if (hasMoved(proposals, next)) refresh();
    setState((current) => current?.load.kind === "loaded"
      ? {
        ...current,
        load: {
          ...current.load,
          proposals: current.load.proposals.map((item) => (item.id === next.id ? next : item)),
        },
      }
      : current);
  }, [proposals, refresh]);

  const replaceCount = useCallback((next: CountProposalView) => {
    if (hasMoved(countProposals, next)) refresh();
    setState((current) => current?.load.kind === "loaded"
      ? {
        ...current,
        load: {
          ...current.load,
          countProposals: current.load.countProposals.map((item) => (item.id === next.id ? next : item)),
        },
      }
      : current);
  }, [countProposals, refresh]);

  const keepRead = useCallback((read: CountProposalView) => {
    setState((current) => current?.load.kind === "loaded"
      ? { ...current, load: { ...current.load, countProposals: keepOpenedItems([read], current.load.countProposals) } }
      : current);
  }, []);
  useRetryOnReconnect(load?.kind === "unavailable", refresh);
  const openAssistant = useCallback(() => {
    window.dispatchEvent(new CustomEvent("terroir:open-assistant"));
  }, []);

  if (load === null || (load.kind === "loaded" && access.kind === "checking")) {
    return (
      <div className="rounded-card border border-rule bg-surface p-lg shadow-card">
        <p role="status" className="text-control text-ink-soft">Loading today…</p>
      </div>
    );
  }
  if (load.kind === "signed-out") {
    return (
      <div className="rounded-card border border-rule bg-surface p-lg shadow-card">
        <p className="text-control text-ink">
          Sign in to see what needs a decision.{" "}
          <Link className="font-medium underline underline-offset-4 focus-ring" href="/pilot">Sign in</Link>
        </p>
      </div>
    );
  }
  if (load.kind === "denied") {
    return (
      <div className="rounded-card border border-rule bg-surface p-lg shadow-card">
        <p className="text-control text-ink-soft">This account doesn&apos;t have access to this venue. Choose another venue from the menu, or ask an owner to check your role.</p>
      </div>
    );
  }
  if (load.kind === "unavailable") {
    return (
      <div role="alert" className="flex flex-wrap items-center justify-between gap-sm rounded-card border border-rule bg-surface p-lg shadow-card">
        <p className="text-control text-ink">Today can&apos;t load right now. Nothing has changed.</p>
        <PressButton size="sm" onClick={refresh}>Try again</PressButton>
      </div>
    );
  }
  if (load.kind === "choices") {
    return (
      <nav aria-label="Choose a venue" className="space-y-md rounded-card border border-rule bg-surface p-lg shadow-card">
        <p className="text-control font-medium text-ink">Choose a venue.</p>
        <ul className="flex flex-col gap-sm">
          {load.contexts.map((context) => (
            <li key={`${context.businessId}:${context.venueId}`}>
              <Link
                className="flex min-h-11 items-center break-words rounded-lg border border-rule bg-surface-raised px-md py-sm text-body-sm font-medium text-ink transition-colors hover:border-mark/50 hover:bg-surface focus-ring"
                href={`/pilot/today${scopeQuery(context)}`}
              >
                {context.businessName}: {context.venueName}
              </Link>
            </li>
          ))}
        </ul>
      </nav>
    );
  }

  const waitingReceiving = load.proposals.filter((item) => item.status === "pending").length;
  const waitingCounts = load.countProposals.filter((item) => item.status === "pending").length;
  const countsLoaded = load.countStatus === "loaded";
  const empty = load.proposals.length + load.countProposals.length === 0;
  const noAdvice = brief.kind === "unavailable" || (brief.kind === "loaded" && brief.brief.cards.length === 0);

  const { partial } = load;
  const openedShown = openedId !== undefined && [...load.proposals, ...load.countProposals].some((item) => sameId(item.id, openedId));
  return (
    <div className="flex min-w-0 flex-col gap-lg">
      {load.stale ? (
        <div role="alert" className="flex flex-wrap items-center justify-between gap-sm rounded-card border border-rule bg-surface p-lg shadow-card">
          <p className="text-control text-ink">Today couldn&apos;t refresh. This is the list from before, and anything you typed is still here.</p>
          <PressButton size="sm" onClick={refresh}>Retry</PressButton>
        </div>
      ) : null}
      <TodaySummary
        scope={load.scope}
        text={load.stale ? "This list may be out of date." : summaryText(waitingReceiving, waitingCounts, countsLoaded, partial)}
        partial={partial}
        waiting={load.stale || waitingReceiving + waitingCounts > 0}
        countsLoaded={countsLoaded || load.stale === true}
        onAsk={openAssistant}
        onRetry={refresh}
      />
      {empty && countsLoaded && noAdvice ? <TodayEmpty scope={load.scope} capabilities={capabilities} /> : null}
      {openedId ? <OpenedNote openedId={openedId} shown={openedShown} last={load.opened} stale={load.stale === true} onRetry={refresh} /> : null}
      <TodayInbox
        openedId={openedId}
        proposals={load.proposals}
        countProposals={load.countProposals}
        scope={load.scope}
        canDecideReceiving={capabilities?.receive !== false}
        canDecideCounts={capabilities?.count !== false}
        onReplaceReceiving={replace}
        onReplaceCount={replaceCount}
        onCountRead={keepRead}
        onReload={refresh}
        advice={<AdvisorySection state={brief} scope={load.scope} onRetry={retryBrief} />}
      />
    </div>
  );
}
