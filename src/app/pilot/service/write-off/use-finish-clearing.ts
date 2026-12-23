"use client";

import { useEffect, useRef } from "react";
import type { PhysicalSnapshot } from "@/domains/custody/physical-recovery";

/** Finishes clearing an entry that a person let go before this page was reloaded or stopped. Once by itself; after that they press it. */
export function useFinishClearing(snapshot: PhysicalSnapshot | null, ready: boolean, finish: (raw: string | null) => void) {
  const tried = useRef<string | null>(null);
  useEffect(() => {
    if (!ready || !snapshot?.journal?.clearing || tried.current === snapshot.raw) return;
    tried.current = snapshot.raw;
    finish(snapshot.raw);
  });
}
