"use client";

import { useSyncExternalStore } from "react";
import type { VenueWineOrder } from "@/domains/custody/venue-wines";

/**
 * Screen view settings that both the screen and the ask agent read and change:
 * the Wines search, place filter, order and open row. Kept for the visit only, never saved.
 */
export type WinesView = { query: string; placeId: string; order: VenueWineOrder; selected: string | null };
export type ViewState = { wines: WinesView };

export const initialViewState = (): ViewState => ({ wines: { query: "", placeId: "", order: "name", selected: null } });

let view: ViewState = initialViewState();
const listeners = new Set<() => void>();
const SERVER_VIEW = initialViewState();

export function readViewState(): ViewState { return view; }
export function setWinesView(patch: Partial<WinesView>) {
  view = { ...view, wines: { ...view.wines, ...patch } };
  listeners.forEach((listener) => listener());
}
/** Back to the first view: Reset demo calls this, and tests do between cases. */
export function resetViewState() {
  view = initialViewState();
  listeners.forEach((listener) => listener());
}
export const resetViewStateForTests = resetViewState;

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

export function useViewState(): ViewState {
  return useSyncExternalStore(subscribe, readViewState, () => SERVER_VIEW);
}
