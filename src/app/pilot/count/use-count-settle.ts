import { startTransition, useEffect, useState } from "react";
import type { CustodyScope } from "@/domains/custody/contract";
import type { PhysicalJournal } from "@/domains/custody/physical-recovery";
import { operationStorage } from "../service/use-physical-operation";
import { settleSentCount } from "./count-close";

/** Marks the part of a recorded count as done when its numbers are no longer here, and says when that couldn't be saved. */
export function useCountSettle({ actorUserId, scope, journal, accessCurrent, refresh }: {
  actorUserId: string; scope: CustodyScope; journal: PhysicalJournal | null; accessCurrent: () => boolean; refresh: () => void;
}) {
  const [behind, setBehind] = useState<PhysicalJournal | null>(null);
  useEffect(() => {
    if (!accessCurrent() || journal?.status !== "confirmed") return;
    const settled = settleSentCount(operationStorage(), actorUserId, scope, journal.request);
    startTransition(() => setBehind(settled ? null : journal));
  }, [journal, actorUserId, scope, accessCurrent]);
  function settleAgain() {
    if (!accessCurrent() || !journal || behind !== journal || !settleSentCount(operationStorage(), actorUserId, scope, journal.request)) return;
    // The plan on screen is read again with the stock.
    setBehind(null); refresh();
  }
  return { planBehind: journal !== null && behind === journal, settleAgain };
}
