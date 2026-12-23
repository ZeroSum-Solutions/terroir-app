"use client";

import { useEffect, useRef, useState } from "react";
import { PressButton } from "@/components/terroir-ui/press-button";
import type { CustodyScope } from "@/domains/custody/contract";
import type { ExactBottleItem } from "@/domains/custody/stock-page";
import { fetchExactPackageBottles } from "./stock-browser-api";

export type ExactBottleDrilldownProps = {
  actorUserId: string;
  scope: CustodyScope;
  packageId: string;
  placeId?: string;
  wineLabel: string;
  onSelectBottle?: (bottleId: string) => void;
  onSelectExactBottle?: (bottle: ExactBottleItem) => void;
  onClose: () => void;
};

type DrilldownState =
  | { kind: "signed-out" | "denied" | "unavailable" }
  | {
    kind: "loaded";
    bottles: ExactBottleItem[];
    hasMore: boolean;
    nextAfterBottleId: string | null;
    loadingMore: boolean;
    loadMoreError: boolean;
  };

export function ExactBottleDrilldown({
  actorUserId,
  scope,
  packageId,
  placeId,
  wineLabel,
  onSelectBottle,
  onSelectExactBottle,
  onClose,
}: ExactBottleDrilldownProps) {
  const [revision, setRevision] = useState(0);
  const requestKey = `${actorUserId}:${scope.actorId}:${scope.tenantId}:${scope.venueId}:${packageId}:${placeId ?? ""}:${revision}`;
  const [resolved, setResolved] = useState<{ key: string; state: DrilldownState } | null>(null);
  const loadMoreControllerRef = useRef<AbortController | null>(null);

  useEffect(() => {
    const controller = new AbortController();
    loadMoreControllerRef.current?.abort();
    loadMoreControllerRef.current = null;
    void fetchExactPackageBottles({
      actorUserId,
      scope,
      packageId,
      placeId,
      limit: 25,
      signal: controller.signal,
    }).then((result) => {
      if (controller.signal.aborted) return;
      if (result.kind !== "loaded") {
        setResolved({ key: requestKey, state: { kind: result.kind } });
        return;
      }
      setResolved({
        key: requestKey,
        state: {
          kind: "loaded",
          bottles: result.data.bottles,
          hasMore: result.data.hasMore,
          nextAfterBottleId: result.data.nextAfterBottleId,
          loadingMore: false,
          loadMoreError: false,
        },
      });
    });
    return () => {
      controller.abort();
      loadMoreControllerRef.current?.abort();
      loadMoreControllerRef.current = null;
    };
  }, [actorUserId, scope, packageId, placeId, requestKey]);

  const current = resolved?.key === requestKey ? resolved.state : null;

  function handleLoadMore() {
    if (current?.kind !== "loaded" || !current.hasMore || !current.nextAfterBottleId || current.loadingMore) return;
    const targetKey = requestKey;
    const afterBottleId = current.nextAfterBottleId;
    loadMoreControllerRef.current?.abort();
    const controller = new AbortController();
    loadMoreControllerRef.current = controller;

    setResolved((prev) => (prev?.key === targetKey && prev.state.kind === "loaded"
      ? { key: targetKey, state: { ...prev.state, loadingMore: true, loadMoreError: false } }
      : prev));

    void fetchExactPackageBottles({
      actorUserId,
      scope,
      packageId,
      placeId,
      limit: 25,
      afterBottleId,
      signal: controller.signal,
    }).then((result) => {
      if (controller.signal.aborted) return;
      setResolved((prev) => {
        if (prev?.key !== targetKey || prev.state.kind !== "loaded") return prev;
        if (result.kind !== "loaded") {
          if (result.kind === "unavailable") {
            return { key: targetKey, state: { ...prev.state, loadingMore: false, loadMoreError: true } };
          }
          return { key: targetKey, state: { kind: result.kind } };
        }
        const seen = new Set(prev.state.bottles.map((b) => b.bottleId));
        const merged = [...prev.state.bottles, ...result.data.bottles.filter((b) => !seen.has(b.bottleId))];
        return {
          key: targetKey,
          state: {
            kind: "loaded",
            bottles: merged,
            hasMore: result.data.hasMore,
            nextAfterBottleId: result.data.nextAfterBottleId,
            loadingMore: false,
            loadMoreError: false,
          },
        };
      });
    });
  }

  return (
    <section
      aria-label={`Exact bottles for ${wineLabel}`}
      className="mt-sm min-w-0 space-y-sm rounded-card border border-rule bg-surface-raised p-sm"
    >
      <div className="flex flex-wrap items-center justify-between gap-sm">
        <h4 className="min-w-0 break-words font-serif text-subheading">Exact bottles · {wineLabel}</h4>
        <PressButton onClick={onClose}>Close exact bottles</PressButton>
      </div>
      {onSelectBottle ? <p className="text-control text-ink-soft">
        Choose a specific physical bottle below. Actions only run on an explicitly selected exact bottle.
      </p> : null}

      {!current ? <p role="status" className="text-control">Loading exact bottles…</p> : null}
      {current?.kind === "signed-out" ? (
        <p role="status" className="text-control text-risk-ink">Sign in required to inspect exact bottles.</p>
      ) : null}
      {current?.kind === "denied" ? (
        <p role="status" className="text-control text-risk-ink">Access is not assigned for this venue.</p>
      ) : null}
      {current?.kind === "unavailable" ? (
        <div className="space-y-sm">
          <p role="status" className="text-control text-risk-ink">Exact bottles are temporarily unavailable.</p>
          <PressButton onClick={() => setRevision((v) => v + 1)}>Retry exact bottles</PressButton>
        </div>
      ) : null}

      {current?.kind === "loaded" ? (
        current.bottles.length === 0 ? (
          <p role="status" className="text-control text-ink-soft">
            No tracked physical bottles exist yet for this package at this location.
          </p>
        ) : (
          <div className="space-y-sm">
            <ul aria-label="Exact physical bottles" className="grid gap-sm">
              {current.bottles.map((bottle) => (
                <li key={bottle.bottleId} className="min-w-0 rounded-card border border-rule bg-surface shadow-card p-sm">
                  <p className="break-all text-control">
                    Bottle <span className="font-mono">{bottle.bottleId}</span>
                  </p>
                  <p className="break-all text-control text-ink-soft">
                    Lot <span className="font-mono">{bottle.lotId}</span> · {bottle.locationLabel}
                  </p>
                  <p className="text-control text-ink-soft">
                    {bottle.status} · <span className="font-mono">{bottle.remainingMl} / {bottle.capturedCapacityMl} ml</span>
                  </p>
                  {onSelectBottle ? <PressButton
                    tone="primary"
                    className="mt-sm max-w-full whitespace-normal"
                    aria-label={`Select exact bottle ${bottle.bottleId}`}
                    onClick={() => {
                      onSelectBottle(bottle.bottleId);
                      onSelectExactBottle?.(bottle);
                    }}
                  >
                    Select exact bottle · {bottle.bottleId.slice(-8)}
                  </PressButton> : null}
                </li>
              ))}
            </ul>
            {current.hasMore && current.nextAfterBottleId ? (
              <div className="space-y-xs">
                <p className="text-control text-ink-soft">
                  Showing {current.bottles.length} exact bottles so far.
                </p>
                {current.loadMoreError ? (
                  <p role="status" className="text-control text-risk-ink">
                    Could not load more bottles. Try again.
                  </p>
                ) : null}
                <PressButton busy={current.loadingMore} disabled={current.loadingMore} onClick={handleLoadMore}>
                  {current.loadingMore ? "Loading more bottles…" : "Load more bottles"}
                </PressButton>
              </div>
            ) : null}
          </div>
        )
      ) : null}
    </section>
  );
}
