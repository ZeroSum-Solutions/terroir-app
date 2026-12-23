import { useMemo, useSyncExternalStore } from "react";
import { vi } from "vitest";

const listeners = new Set<() => void>();
const subscribe = (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; };

/** Stands in for next/navigation: the query follows the browser's address, and a change to it draws the page again. */
export const navigation = {
  useSearchParams: () => {
    const search = useSyncExternalStore(subscribe, () => window.location.search);
    return useMemo(() => new URLSearchParams(search), [search]);
  },
};

/** Opens at `href` and lets later address changes reach the page, as the app router does. */
export function openAt(href: string): void {
  vi.restoreAllMocks();
  const replace = window.history.replaceState.bind(window.history);
  vi.spyOn(window.history, "replaceState").mockImplementation((state, unused, url) => {
    replace(state, unused, url);
    listeners.forEach((listener) => listener());
  });
  window.history.replaceState(null, "", href);
}

/** The restaurant and venue the address names now, which is what the header shows. */
export function namedNow(): { businessId: string | null; venueId: string | null } {
  const params = new URLSearchParams(window.location.search);
  return { businessId: params.get("businessId"), venueId: params.get("venueId") };
}
