"use client";

import { useEffect, useState } from "react";
import { Sparkles } from "lucide-react";

import { PressButton } from "@/components/terroir-ui/press-button";
import { workspacesSchema } from "@/domains/personas/workspace-context";
import { readFetch } from "@/lib/pilot/read-fetch";
import { requestOpenAssistant } from "@/lib/pilot/assistant-events";
import type { VenueSelection } from "./variance-review";

/**
 * Surfaces a compact trigger to open the shared Pilot Shell's Ask Terroir
 * drawer from Stock Count without mounting a duplicate assistant sheet.
 */
export function CountAgentExtras({ initialScope }: { initialScope?: VenueSelection }) {
  const businessId = initialScope?.businessId;
  const venueId = initialScope?.venueId;
  const scopeKey = businessId && venueId ? `${businessId}:${venueId}` : "";

  const [sessionEpoch, setSessionEpoch] = useState(0);
  const [authorized, setAuthorized] = useState<{
    scopeKey: string;
    sessionEpoch: number;
    venueName: string;
  } | null>(null);

  useEffect(() => {
    const onSessionChanged = () => setSessionEpoch((n) => n + 1);
    window.addEventListener("terroir:session-changed", onSessionChanged);
    return () => window.removeEventListener("terroir:session-changed", onSessionChanged);
  }, []);

  useEffect(() => {
    if (!businessId || !venueId) return;
    const controller = new AbortController();
    void readFetch("/api/pilot/workspaces", { cache: "no-store", signal: controller.signal })
      .then(async (response) => {
        if (controller.signal.aborted) return;
        if (!response.ok) {
          setAuthorized(null);
          return;
        }
        const parsed = workspacesSchema.safeParse(await response.json().catch(() => null));
        if (controller.signal.aborted) return;
        const match = parsed.success
          ? parsed.data.contexts.find(
            (context): context is Extract<typeof context, { kind: "business" }> =>
              context.kind === "business"
              && context.tenantId === businessId
              && context.venueId === venueId,
          )
          : undefined;
        setAuthorized(
          match?.capabilities.count
            ? { scopeKey, sessionEpoch, venueName: match.venueName }
            : null,
        );
      })
      .catch(() => {
        if (!controller.signal.aborted) setAuthorized(null);
      });
    return () => controller.abort();
  }, [businessId, venueId, scopeKey, sessionEpoch]);

  if (!scopeKey || !authorized || authorized.scopeKey !== scopeKey || authorized.sessionEpoch !== sessionEpoch) {
    return null;
  }

  return (
    <div className="mt-lg flex flex-wrap items-center justify-between gap-sm rounded-card border border-rule bg-surface-raised p-md">
      <p className="text-body-sm text-ink-soft">
        Questions about this count for <strong className="text-ink">{authorized.venueName}</strong>?
      </p>
      <PressButton tone="secondary" onClick={() => requestOpenAssistant()}>
        <span className="inline-flex items-center gap-xs">
          <Sparkles size={16} aria-hidden="true" />
          <span>Ask Terroir about this count</span>
        </span>
      </PressButton>
    </div>
  );
}
