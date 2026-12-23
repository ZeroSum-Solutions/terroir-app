"use client";

import { useEffect } from "react";

/**
 * Turns on public/sw.js, which only shows the static offline page when a page
 * can't be opened. The app works the same without it, so a refusal is ignored.
 * How to remove it from devices is written at the top of public/sw.js.
 */
export function RegisterOfflinePage() {
  useEffect(() => {
    if (process.env.NODE_ENV !== "production" || !("serviceWorker" in navigator)) return;
    void navigator.serviceWorker.register("/sw.js", { scope: "/", updateViaCache: "none" }).catch(() => undefined);
  }, []);
  return null;
}
