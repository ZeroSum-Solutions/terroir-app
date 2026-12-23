"use client";

import { useEffect, useSyncExternalStore } from "react";

import type { AgentEntityKind } from "@/domains/agents/context";
import { isPilotVisibilityCheck } from "./navigation-events";

/**
 * What the screen has chosen, for Ask Terroir. A page says which bottle, wine,
 * delivery or count is on screen; the drawer, mounted beside the pages, reads
 * it for its own venue only. Nothing here is stored or trusted: the server
 * checks again that this person may see it in this venue.
 */
export type ScreenEntity = Readonly<{ businessId: string; venueId: string; kind: AgentEntityKind; id: string; label: string }>;
/** `choice` is new each time something is published, so a screen that goes away takes back only its own. */
export type PublishedEntity = ScreenEntity & Readonly<{ choice: number }>;

const UNNAMED: Record<AgentEntityKind, string> = {
  bottle: "This bottle", wine: "This wine", package: "This wine", delivery: "This delivery", count: "This count",
};
const ID = /[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}/i;
const isId = (value: string) => value.length === 36 && ID.test(value);

/** The words for the chip. An id is never shown: a missing or id-like label becomes "This bottle". */
export function entityWords(entity: { kind: AgentEntityKind; label?: string }): string {
  const label = entity.label?.trim() ?? "";
  return label && !ID.test(label) ? label : UNNAMED[entity.kind];
}

let published: PublishedEntity | null = null;
let choices = 0;
const listeners = new Set<() => void>();

function replace(next: PublishedEntity | null) {
  if (published === next) return;
  if (!published) window.addEventListener("terroir:session-changed", onSessionChanged);
  if (!next) window.removeEventListener("terroir:session-changed", onSessionChanged);
  published = next;
  for (const listener of [...listeners]) listener();
}

/** Someone else may be signed in now. Coming back to the tab is only a check, and the page keeps its choice through it. */
function onSessionChanged(event: Event) {
  if (!isPilotVisibilityCheck(event)) replace(null);
}

/** Returns how to take it back. That leaves alone whatever another screen has published since. */
function publish(entity: ScreenEntity): () => void {
  const choice = ++choices;
  replace({ ...entity, choice });
  return () => { if (published?.choice === choice) replace(null); };
}

/**
 * One line in a screen: pass what is chosen, or null when nothing is. It is
 * cleared when the choice, venue or screen goes away. Ids that aren't usable
 * publish nothing, since the server would refuse the whole question for them.
 */
export function usePublishAssistantEntity(entity: ScreenEntity | null): void {
  const usable = entity && Object.hasOwn(UNNAMED, entity.kind) && isId(entity.businessId) && isId(entity.venueId) && isId(entity.id) ? entity : null;
  const { businessId, venueId, kind, id, label } = usable ?? {};
  useEffect(() => {
    if (businessId === undefined || venueId === undefined || kind === undefined || id === undefined) return;
    return publish({ businessId, venueId, kind, id, label: label ?? "" });
  }, [businessId, venueId, kind, id, label]);
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

/** What is chosen on screen, only while it belongs to this business and venue. */
export function useAssistantEntity(venue: { businessId: string; venueId: string } | null): PublishedEntity | null {
  const entity = useSyncExternalStore(subscribe, () => published, () => null);
  return entity && venue && entity.businessId.toLowerCase() === venue.businessId.toLowerCase()
    && entity.venueId.toLowerCase() === venue.venueId.toLowerCase() ? entity : null;
}
