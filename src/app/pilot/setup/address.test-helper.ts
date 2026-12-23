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
  // Follows with the page, not the address: while another page is on its way this still names the one on screen.
  usePathname: () => pathname,
};
let pathname = "/";
let change = (href: string) => { window.history.replaceState(null, "", href); };

/** Back or Forward: the browser has already changed the address when the page hears of it. */
export function goBackTo(href: string, heard = true): void {
  change(href);
  if (heard) listeners.forEach((listener) => listener());
}

/** Opens at `href` and lets later address changes reach the page, as the app router does. */
export function openAt(href: string): void {
  vi.restoreAllMocks();
  const replace = window.history.replaceState.bind(window.history);
  change = (next) => { replace(null, "", next); };
  vi.spyOn(window.history, "replaceState").mockImplementation((state, unused, url) => {
    replace(state, unused, url);
    listeners.forEach((listener) => listener());
  });
  window.history.replaceState(null, "", href);
  pathname = window.location.pathname;
}

/** The restaurant and venue the address names now, which is what the header shows. */
export function namedNow(): { businessId: string | null; venueId: string | null } {
  const params = new URLSearchParams(window.location.search);
  return { businessId: params.get("businessId"), venueId: params.get("venueId") };
}
