"use client";

import { useEffect, useState } from "react";

import { PilotAssistantSheet, type AssistantScope } from "@/components/pilot-assistant";
import { workspacesSchema } from "@/domains/personas/workspace-context";
import type { VenueSelection } from "./variance-review";

/**
 * Mounts the live Ask Terroir assistant sheet alongside Stock Count only when
 * a venue scope is selected and the active signed-in session authorizes it.
 */
export function CountAgentExtras({ initialScope }: { initialScope?: VenueSelection }) {
  const businessId = initialScope?.businessId;
  const venueId = initialScope?.venueId;
  const scopeKey = businessId && venueId ? `${businessId}:${venueId}` : "";

  const [sessionEpoch, setSessionEpoch] = useState(0);
  const [authorized, setAuthorized] = useState<{
    scopeKey: string;
    sessionEpoch: number;
    scope: AssistantScope;
  } | null>(null);

  useEffect(() => {
    const onSessionChanged = () => setSessionEpoch((n) => n + 1);
    window.addEventListener("terroir:session-changed", onSessionChanged);
    return () => window.removeEventListener("terroir:session-changed", onSessionChanged);
  }, []);

  useEffect(() => {
    if (!businessId || !venueId) return;
    const controller = new AbortController();
    void fetch("/api/pilot/workspaces", { cache: "no-store", signal: controller.signal })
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
          match
            ? {
              scopeKey,
              sessionEpoch,
              scope: { businessId, venueId, venueName: match.venueName },
            }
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
    <div className="mt-lg">
      <PilotAssistantSheet
        key={`${sessionEpoch}:${scopeKey}`}
        scope={authorized.scope}
        route="/pilot/count"
      />
    </div>
  );
}
