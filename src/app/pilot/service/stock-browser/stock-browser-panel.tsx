"use client";

import { useEffect, useMemo, useState, type FormEvent } from "react";
import { PressButton } from "@/components/terroir-ui/press-button";
import type { CustodyScope } from "@/domains/custody/contract";
import { STOCK_PAGE_DEFAULT_LIMIT, type ExactBottleItem, type PagedStockItem } from "@/domains/custody/stock-page";
import { fetchPagedStock, type PagedStockLoad } from "./stock-browser-api";
import { StockSummaryRow } from "./stock-summary-row";

export type StockBrowserPanelProps = {
  actorUserId: string;
  scope: CustodyScope;
  /** Omitted where nothing can act on a bottle: the browser then only shows stock. */
  onSelectBottle?: (bottleId: string) => void;
  onSelectExactBottle?: (bottle: ExactBottleItem) => void;
  placeId?: string;
  pageSize?: number;
};

type CursorStep = { cursor: string | null; expectedFingerprint: string | null };

const INACTIVE_CONTROL =
  "aria-disabled:translate-y-0 aria-disabled:cursor-not-allowed aria-disabled:border-rule aria-disabled:[background:var(--t-surface-sunken)] aria-disabled:text-ink-disabled aria-disabled:shadow-none aria-disabled:backdrop-blur-none";

export function StockBrowserPanel(props: StockBrowserPanelProps) {
  const { actorUserId, scope } = props;
  return (
    <StockBrowserSurface
      key={`${actorUserId}:${scope.actorId}:${scope.tenantId}:${scope.venueId}:${props.placeId ?? ""}`}
      {...props}
    />
  );
}

function StockBrowserSurface({
  actorUserId,
  scope,
  onSelectBottle,
  onSelectExactBottle,
  placeId,
  pageSize = STOCK_PAGE_DEFAULT_LIMIT,
}: StockBrowserPanelProps) {
  const limit = Math.max(1, Math.min(100, Math.trunc(pageSize)));
  const [draftQuery, setDraftQuery] = useState("");
  const [activeQuery, setActiveQuery] = useState("");
  const [steps, setSteps] = useState<CursorStep[]>([{ cursor: null, expectedFingerprint: null }]);
  const [revision, setRevision] = useState(0);
  const [sessionEpoch, setSessionEpoch] = useState(0);
  const [inspected, setInspected] = useState<{ key: string; item: PagedStockItem } | null>(null);

  const currentStep = steps[steps.length - 1];
  const requestIdentity = useMemo(
    () => ({
      actorUserId,
      actorId: scope.actorId,
      tenantId: scope.tenantId,
      venueId: scope.venueId,
      placeId: placeId ?? "",
      limit,
      activeQuery,
      cursor: currentStep.cursor,
      expectedFingerprint: currentStep.expectedFingerprint,
      revision,
      sessionEpoch,
    }),
    [actorUserId, scope.actorId, scope.tenantId, scope.venueId, placeId, limit, activeQuery, currentStep.cursor, currentStep.expectedFingerprint, revision, sessionEpoch],
  );

  const [resolved, setResolved] = useState<{ identity: typeof requestIdentity; result: PagedStockLoad } | null>(null);

  useEffect(() => {
    const onSessionChange = () => {
      setSteps([{ cursor: null, expectedFingerprint: null }]);
      setInspected(null);
      setSessionEpoch((epoch) => epoch + 1);
    };
    window.addEventListener("terroir:session-changed", onSessionChange);
    return () => window.removeEventListener("terroir:session-changed", onSessionChange);
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    void fetchPagedStock({
      actorUserId,
      scope,
      limit,
      cursor: currentStep.cursor,
      query: activeQuery,
      placeId,
      expectedFingerprint: currentStep.expectedFingerprint,
      signal: controller.signal,
    }).then((result) => {
      if (!controller.signal.aborted) setResolved({ identity: requestIdentity, result });
    });
    return () => controller.abort();
  }, [actorUserId, scope, limit, currentStep.cursor, currentStep.expectedFingerprint, activeQuery, placeId, requestIdentity]);

  const current = resolved?.identity === requestIdentity ? resolved.result : null;
  const page = current?.kind === "loaded" ? current.data : null;
  const activeInspection = inspected && page && !page.staleFingerprint ? inspected : null;

  function restartFromPageOne() {
    setSteps([{ cursor: null, expectedFingerprint: null }]);
    setInspected(null);
    setRevision((value) => value + 1);
  }

  function handleSearchSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setActiveQuery(draftQuery.trim());
    restartFromPageOne();
  }

  function handleClearSearch() {
    setDraftQuery("");
    setActiveQuery("");
    restartFromPageOne();
  }

  function goPrevious() {
    if (!current || steps.length <= 1) return;
    setInspected(null);
    setSteps((prev) => prev.slice(0, -1));
  }

  function goNext() {
    if (!page || page.staleFingerprint || !page.nextCursor) return;
    setInspected(null);
    setSteps((prev) => [...prev, { cursor: page.nextCursor, expectedFingerprint: page.fingerprint }]);
  }

  return (
    <section
      aria-label="Cellar stock browser"
      className="min-w-0 space-y-md rounded-card border border-rule bg-surface p-lg shadow-card"
    >
      <header className="min-w-0 space-y-xs">
        <p className="inline-flex w-fit items-center rounded-pill border border-rule-strong/70 bg-surface-raised px-3 py-1 font-mono text-xs font-medium text-ink-soft">
          Cellar ledger
        </p>
        <h2 className="font-serif text-subheading text-ink">Browse cellar stock</h2>
        <p className="text-control text-ink-soft">
          {onSelectBottle ? "Paged view for large cellars. Inspect exact bottles before selecting one for service or count actions."
            : "Paged view for large cellars. Inspect exact bottles to see what is open and how much is left."}
        </p>
      </header>

      <form role="search" onSubmit={handleSearchSubmit} className="flex min-w-0 flex-wrap items-end gap-sm">
        <label className="min-w-0 flex-1 basis-56 text-control">
          <span className="mb-xs block text-caption font-medium uppercase tracking-wider text-ink-soft">
            Search wine, producer, vintage, or place
          </span>
          <input
            type="search"
            value={draftQuery}
            onChange={(event) => setDraftQuery(event.target.value)}
            placeholder="e.g. Margaux or Rack 1"
            className="min-h-11 w-full min-w-0 rounded-pill border border-rule-strong bg-surface-raised px-md text-base text-ink transition-colors placeholder:text-grey hover:border-mark/50 focus:bg-surface focus-ring"
          />
        </label>
        <div className="flex flex-wrap gap-sm">
          <PressButton type="submit" tone="primary" size="md">Search</PressButton>
          {activeQuery || draftQuery ? <PressButton size="sm" onClick={handleClearSearch}>Clear search</PressButton> : null}
        </div>
      </form>

      {!current ? (
        <p role="status" className="rounded-lg border border-rule bg-surface-raised px-md py-sm text-control text-ink-soft">
          Loading cellar stock page…
        </p>
      ) : null}
      {current?.kind === "signed-out" ? (
        <p role="status" className="rounded-lg border border-risk-ink/35 bg-risk-wash p-sm text-control text-risk-ink">
          Sign in required to browse stock.
        </p>
      ) : null}
      {current?.kind === "denied" ? (
        <p role="status" className="rounded-lg border border-risk-ink/35 bg-risk-wash p-sm text-control text-risk-ink">
          Stock access is not assigned for this venue.
        </p>
      ) : null}
      {current?.kind === "unavailable" ? (
        <div className="space-y-sm rounded-lg border border-risk-ink/35 bg-risk-wash p-sm">
          <p role="status" className="text-control text-risk-ink">Stock is temporarily unavailable.</p>
          <PressButton size="sm" onClick={() => setRevision((value) => value + 1)}>Retry</PressButton>
        </div>
      ) : null}

      {page?.staleFingerprint ? (
        <div role="alert" className="space-y-sm rounded-lg border border-risk-ink/35 bg-risk-wash p-md text-risk-ink">
          <p className="text-control font-medium">
            Cellar stock changed while browsing. Refresh from page 1 to keep pages consistent.
          </p>
          <PressButton tone="primary" size="sm" onClick={restartFromPageOne}>Refresh from page 1</PressButton>
        </div>
      ) : null}

      {page && !page.staleFingerprint ? (
        <div className="min-w-0 space-y-md">
          <p role="status" className="rounded-lg border border-rule bg-surface-raised px-md py-sm text-body-sm text-ink-soft">
            Page <span className="font-mono font-medium text-ink">{steps.length}</span> ·{" "}
            <span className="font-mono font-medium text-ink">{page.items.length}</span> shown of{" "}
            <span className="font-mono font-medium text-ink">{page.totalSummaryRows}</span> summary rows
            {activeQuery ? ` · filter “${activeQuery}”` : ""}
          </p>

          {page.items.length === 0 ? (
            <p className="rounded-lg border border-rule bg-surface-raised p-md text-control text-ink-soft">
              {page.nextCursor
                ? "No matches on this scanned page. Continue to Next page to scan more stock."
                : activeQuery
                  ? "No stock items matched your search."
                  : "No stock summary rows recorded in this venue."}
            </p>
          ) : (
            <ul aria-label="Paged stock summary" className="grid gap-sm">
              {page.items.map((item) => (
                <StockSummaryRow
                  key={item.key}
                  item={item}
                  isOpen={activeInspection?.key === item.key}
                  actorUserId={actorUserId}
                  scope={scope}
                  onToggleInspect={() => setInspected(activeInspection?.key === item.key ? null : { key: item.key, item })}
                  onSelectBottle={onSelectBottle}
                  onSelectExactBottle={onSelectExactBottle}
                />
              ))}
            </ul>
          )}
        </div>
      ) : null}

      <nav aria-label="Stock browser pages" aria-busy={!current} className="flex flex-wrap gap-sm border-t border-rule pt-md">
        <PressButton size="sm" className={INACTIVE_CONTROL} aria-disabled={!current || steps.length <= 1} onClick={goPrevious}>
          Previous page
        </PressButton>
        <PressButton
          size="sm"
          className={INACTIVE_CONTROL}
          aria-disabled={!page || page.staleFingerprint || !page.nextCursor}
          onClick={goNext}
        >
          Next page
        </PressButton>
      </nav>
    </section>
  );
}
