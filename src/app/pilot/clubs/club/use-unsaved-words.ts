"use client";

import { useEffect, useEffectEvent, useState } from "react";

/** Where somebody wanted to go, and which time it is that they were asked. */
export type Leaving = { to: string; time: number };

/**
 * Stops a way out of the page while `isDirty` says that typed words would be lost: a link inside the app, and closing the tab.
 * `leaving` is for a question on the page. `onLeave` hears of a link that was let through, and if the person said yes to it somewhere else. The browser's own back button can't
 * be stopped.
 */
export function useUnsavedWords(isDirty: () => boolean, onLeave: (asked: boolean) => void): { leaving: Leaving | null; stay: () => void } {
  const [leaving, setLeaving] = useState<Leaving | null>(null);
  const dirty = useEffectEvent(isDirty), left = useEffectEvent(onLeave);
  useEffect(() => {
    const inApp = (event: Event) => {
      const { destination, asked } = (event as CustomEvent<{ destination: string; asked?: boolean }>).detail, isLink = destination.startsWith("/");
      if (asked || !dirty()) {
        // Something else on the page can still stop it after this.
        if (isLink) queueMicrotask(() => { if (!event.defaultPrevented) left(asked === true); });
        return;
      }
      event.preventDefault();
      // Signing out says itself that something isn't saved.
      if (isLink) setLeaving((before) => ({ to: destination, time: (before?.time ?? 0) + 1 }));
    };
    const closing = (event: BeforeUnloadEvent) => { if (dirty()) event.preventDefault(); };
    window.addEventListener("terroir:workspace-navigation", inApp);
    window.addEventListener("beforeunload", closing);
    return () => {
      window.removeEventListener("terroir:workspace-navigation", inApp);
      window.removeEventListener("beforeunload", closing);
    };
  }, []);
  return { leaving, stay: () => setLeaving(null) };
}
