"use client";
import { useEffect, useState } from "react";
import type { KnownCosts } from "./history-view";

/** Costs of the original, for a person who may see them. They stay in memory: the draft and the sent record never hold one. */
export type OriginalCosts = { known: (receiptId: string) => KnownCosts | undefined; read: (receiptId: string, signal: AbortSignal) => Promise<KnownCosts> };

/**
 * The costs of the receipt being replaced, read when it is not on screen.
 * "reading" is not "none": until the answer is in, nobody has been told whether
 * a recorded cost would be lost, so the save waits. Pass null when nothing is
 * being replaced; without `costs` the person may not see any, and nothing is read.
 * An answer is dropped when its read is over, so a right that is lost and given
 * back starts again from "reading".
 */
export function useOriginalCosts(receiptId: string | null, costs: OriginalCosts | null): KnownCosts | "reading" {
  const [read, setRead] = useState<{ receiptId: string; costs: KnownCosts } | null>(null);
  const known = receiptId ? costs?.known(receiptId) : undefined, fetchOne = known === undefined ? costs?.read : undefined;
  useEffect(() => {
    if (!fetchOne || !receiptId) return;
    const controller = new AbortController();
    void fetchOne(receiptId, controller.signal).catch((): KnownCosts => "unread")
      .then((found) => { if (!controller.signal.aborted) setRead({ receiptId, costs: found }); });
    return () => { controller.abort(); setRead(null); };
  }, [receiptId, fetchOne]);
  if (!costs || !receiptId) return [];
  return known ?? (read?.receiptId === receiptId ? read.costs : "reading");
}
