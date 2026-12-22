"use client";
import Link from "next/link";
import { useCallback, useEffect, useRef, useState } from "react";
import { Sparkles } from "lucide-react";

import { PressButton } from "@/components/terroir-ui/press-button";
import type { CountProposalView, ProposalView } from "@/domains/agents";
import { loadCountProposals } from "../count/variance-review";
import { loadProposals, scopeQuery, type ProposalLoad, type VenueSelection } from "./today-api";
import { TodayInbox, type CountProposalItem } from "./today-inbox";

type LoadedToday = {
  kind: "loaded";
  scope: VenueSelection;
  proposals: ProposalView[];
  countStatus: "loaded" | "unavailable";
  countProposals: CountProposalItem[];
};

type TodayLoad = Exclude<ProposalLoad, { kind: "loaded" }> | LoadedToday;

function combineTodayLoad(
  receiving: ProposalLoad,
  counts: Awaited<ReturnType<typeof loadCountProposals>>,
): TodayLoad {
  if (receiving.kind !== "loaded") return receiving;
  if (counts.kind === "signed-out" || counts.kind === "denied") return counts;
  const countsOk = counts.kind === "loaded"
    && counts.scope.businessId === receiving.scope.businessId
    && counts.scope.venueId === receiving.scope.venueId;
  return {
    kind: "loaded",
    scope: receiving.scope,
    proposals: receiving.proposals,
    countStatus: countsOk ? "loaded" : "unavailable",
    countProposals: countsOk ? counts.proposals : [],
  };
}

async function loadToday(selection: VenueSelection | undefined, signal: AbortSignal): Promise<TodayLoad> {
  if (selection) {
    const [receiving, counts] = await Promise.all([
      loadProposals(selection, signal),
      loadCountProposals(selection, signal),
    ]);
    return combineTodayLoad(receiving, counts);
  }
  const receiving = await loadProposals(undefined, signal);
  if (receiving.kind !== "loaded") return receiving;
  const counts = await loadCountProposals(receiving.scope, signal);
  return combineTodayLoad(receiving, counts);
}

function sameVenue(a: VenueSelection, b: { businessId?: string; venueId?: string }): boolean {
  return typeof b.businessId === "string"
    && typeof b.venueId === "string"
    && a.businessId.toLowerCase() === b.businessId.toLowerCase()
    && a.venueId.toLowerCase() === b.venueId.toLowerCase();
}

/** The person's unified review inbox for receiving and exact-count proposals in one venue. */
export function TodayClient({ initialScope }: { initialScope?: VenueSelection }) {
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
    loadToday(selection, controller.signal).then(
      (next) => {
        if (controller.signal.aborted) return;
        activeScopeRef.current = next.kind === "loaded" ? next.scope : selection ?? null;
        setState({ scopeKey, sessionEpoch, load: next });
      },
      () => undefined,
    );
    return () => controller.abort();
  }, [businessId, venueId, scopeKey, sessionEpoch, attempt]);

  const load = state && state.scopeKey === scopeKey && state.sessionEpoch === sessionEpoch ? state.load : null;

  const replace = useCallback((next: ProposalView) => {
    setState((current) => current?.load.kind === "loaded"
      ? {
        ...current,
        load: {
          ...current.load,
          proposals: current.load.proposals.map((item) => (item.id === next.id ? next : item)),
        },
      }
      : current);
  }, []);

  const replaceCount = useCallback((next: CountProposalView) => {
    setState((current) => current?.load.kind === "loaded"
      ? {
        ...current,
        load: {
          ...current.load,
          countProposals: current.load.countProposals.map((item) => (item.id === next.id ? next : item)),
        },
      }
      : current);
  }, []);

  const refresh = useCallback(() => setAttempt((n) => n + 1), []);
  const openAssistant = useCallback(() => {
    window.dispatchEvent(new CustomEvent("terroir:open-assistant"));
  }, []);

  if (load === null) {
    return (
      <div className="rounded-card border border-rule bg-surface p-lg shadow-card">
        <p role="status" className="text-control text-ink-soft">Loading proposals…</p>
      </div>
    );
  }
  if (load.kind === "signed-out") {
    return (
      <div className="rounded-card border border-rule bg-surface p-lg shadow-card">
        <p className="text-control text-ink">
          Sign in required.{" "}
          <Link className="font-medium underline underline-offset-4 focus-ring" href="/pilot">Sign in</Link>
        </p>
      </div>
    );
  }
  if (load.kind === "denied") {
    return (
      <div className="rounded-card border border-rule bg-surface p-lg shadow-card">
        <p className="text-control text-ink-soft">This venue is not assigned to you.</p>
      </div>
    );
  }
  if (load.kind === "unavailable") {
    return (
      <div role="alert" className="flex flex-wrap items-center justify-between gap-sm rounded-card border border-rule bg-surface p-lg shadow-card">
        <p className="text-control text-ink">Proposals are temporarily unavailable.</p>
        <PressButton size="sm" onClick={refresh}>Retry</PressButton>
      </div>
    );
  }
  if (load.kind === "choices") {
    return (
      <nav aria-label="Choose a venue" className="space-y-md rounded-card border border-rule bg-surface p-lg shadow-card">
        <p className="text-control font-medium text-ink">Choose the venue to review.</p>
        <ul className="flex flex-col gap-sm">
          {load.contexts.map((context) => (
            <li key={`${context.businessId}:${context.venueId}`}>
              <Link
                className="flex min-h-11 items-center rounded-lg border border-rule bg-surface-raised px-md py-sm text-body-sm font-medium text-ink transition-colors hover:border-mark/50 hover:bg-surface focus-ring"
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
  const waitingTotal = waitingReceiving + waitingCounts;
  const statusText = load.countStatus === "unavailable"
    ? waitingReceiving === 0
      ? "No receiving proposals are waiting for you. Count proposals are temporarily unavailable."
      : `${waitingReceiving} receiving ${waitingReceiving === 1 ? "proposal" : "proposals"} waiting for you. Count proposals are temporarily unavailable.`
    : waitingTotal === 0
      ? "Nothing is waiting for you."
      : `${waitingTotal} waiting for you.`;

  return (
    <div className="flex min-w-0 flex-col gap-lg">
      <section aria-label="Proposals" className="flex min-w-0 flex-col gap-md">
        <div className="flex flex-wrap items-center justify-between gap-md rounded-card border border-rule bg-surface p-md shadow-card sm:px-lg">
          <div className="flex min-w-0 items-center gap-sm">
            <span
              aria-hidden="true"
              className={`size-2.5 shrink-0 rounded-full ${waitingTotal > 0 ? "bg-lit" : "bg-ready"}`}
            />
            <p role="status" className="text-body-sm font-medium text-ink sm:text-control">{statusText}</p>
          </div>
          <PressButton tone="primary" size="md" onClick={openAssistant}>
            <Sparkles size={15} strokeWidth={1.75} aria-hidden="true" />
            Ask Terroir
          </PressButton>
        </div>

        {load.countStatus === "unavailable" ? (
          <div role="alert" className="flex flex-wrap items-center justify-between gap-sm rounded-card border border-risk-ink/35 bg-risk-wash p-md text-risk-ink shadow-sm">
            <p className="text-body-sm font-medium">Count proposals are temporarily unavailable.</p>
            <PressButton size="sm" onClick={refresh}>Retry</PressButton>
          </div>
        ) : null}

        <TodayInbox
          proposals={load.proposals}
          countProposals={load.countProposals}
          scope={load.scope}
          onReplaceReceiving={replace}
          onReplaceCount={replaceCount}
          onReload={refresh}
        />
      </section>
    </div>
  );
}
