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
import {
  keepShownCards, loadToday, sameVenue, takeCountRead, takeReceiptRead, withCount, withReceipt,
  type LoadedToday, type TakenRead, type TodayLoad,
} from "./today-load";
import { TodayEmpty, TodaySummary, summaryText } from "./today-summary";

type Shown = { scopeKey: string; sessionEpoch: number; load: TodayLoad };

/** Today at one venue: what needs a decision, what is worth a look, then what happened recently. `openedId` is one a link asked for. */
export function TodayClient({ initialScope, openedId }: { initialScope?: VenueSelection; openedId?: string }) {
  const businessId = initialScope?.businessId;
  const venueId = initialScope?.venueId;
  const scopeKey = businessId && venueId ? `${businessId}:${venueId}` : "";

  const [sessionEpoch, setSessionEpoch] = useState(0);
  const [attempt, setAttempt] = useState(0);
  const [state, setState] = useState<Shown | null>(null);
  // What is on screen, set the moment an answer is taken. Two answers can land before React redraws, and the second
  // has to be weighed against the first.
  const shown = useRef<Shown | null>(null);
  const reading = useRef<AbortController | null>(null);
  const activeScopeRef = useRef<VenueSelection | null>(initialScope ?? null);
  const show = useCallback((load: TodayLoad) => {
    shown.current = { scopeKey, sessionEpoch, load };
    setState(shown.current);
  }, [scopeKey, sessionEpoch]);
  /** The list on screen, or null once the venue or the person has changed since this was made. */
  const loadedHere = useCallback((): LoadedToday | null => {
    const now = shown.current;
    return now?.scopeKey === scopeKey && now.sessionEpoch === sessionEpoch && now.load.kind === "loaded" ? now.load : null;
  }, [scopeKey, sessionEpoch]);
  /** Reads everything again. A read already on its way is older than whatever asked for this, so it is dropped now. */
  const refresh = useCallback(() => {
    reading.current?.abort();
    setAttempt((n) => n + 1);
  }, []);

  useEffect(() => {
    const onSessionChanged = () => setSessionEpoch((n) => n + 1);
    const onProposalChanged = (event: Event) => {
      const detail = (event as CustomEvent<{ businessId?: string; venueId?: string } | null>).detail;
      if (detail?.businessId && detail?.venueId && activeScopeRef.current && !sameVenue(activeScopeRef.current, detail)) {
        return;
      }
      refresh();
    };
    window.addEventListener("terroir:session-changed", onSessionChanged);
    window.addEventListener("terroir:proposal-changed", onProposalChanged);
    return () => {
      window.removeEventListener("terroir:session-changed", onSessionChanged);
      window.removeEventListener("terroir:proposal-changed", onProposalChanged);
    };
  }, [refresh]);

  useEffect(() => {
    const controller = new AbortController();
    reading.current = controller;
    const selection = businessId && venueId ? { businessId, venueId } : undefined;
    loadToday(selection, openedId, controller.signal).then(
      (next) => {
        if (!controller.signal.aborted) show(keepShownCards(loadedHere(), next));
      },
      () => undefined,
    );
    return () => controller.abort();
  }, [businessId, venueId, openedId, attempt, show, loadedHere]);

  const load = state && state.scopeKey === scopeKey && state.sessionEpoch === sessionEpoch ? state.load : null;
  useEffect(() => {
    activeScopeRef.current = load?.kind === "loaded" ? load.scope : businessId && venueId ? { businessId, venueId } : null;
  }, [load, businessId, venueId]);
  // Read alongside the proposals when the venue is in the address, so actions never appear and then vanish.
  const access = useVenueCapabilities(load?.kind === "loaded" ? load.scope : initialScope ?? null, sessionEpoch);
  const capabilities = access.kind === "known" ? access.value : null;
  // Its own read: advice that is slow or down never holds up a decision.
  const { brief, retry: retryBrief } = useBrief(load?.kind === "loaded" ? load.scope : initialScope ?? null, sessionEpoch, attempt);

  // One decision can change others: a confirmed count blocks a receipt's undo, and advice rests on both. So everything
  // is read again after one.
  const decideReceipt = useCallback((next: ProposalView, asked: ProposalView) => {
    const now = loadedHere();
    if (now) show(withReceipt(now, next, asked));
    refresh();
  }, [loadedHere, show, refresh]);
  const decideCount = useCallback((next: CountProposalItem, asked: CountProposalItem) => {
    const now = loadedHere();
    if (now) show(withCount(now, next, asked));
    refresh();
  }, [loadedHere, show, refresh]);

  /** Shows what a single read gave. When it differs from the list, the list is behind and is read again. */
  const takeRead = useCallback((taken: TakenRead | null) => {
    if (!taken) return;
    show(taken.load);
    if (taken.moved) refresh();
  }, [show, refresh]);
  const readReceipt = useCallback((read: ProposalView, asked: ProposalView) => takeRead(takeReceiptRead(loadedHere(), read, asked)), [loadedHere, takeRead]);
  const readCount = useCallback((read: CountProposalView, asked: CountProposalItem) => takeRead(takeCountRead(loadedHere(), read, asked)), [loadedHere, takeRead]);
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
        onReceiptDecided={decideReceipt}
        onReceiptRead={readReceipt}
        onCountDecided={decideCount}
        onCountRead={readCount}
        advice={<AdvisorySection state={brief} scope={load.scope} onRetry={retryBrief} />}
      />
    </div>
  );
}
