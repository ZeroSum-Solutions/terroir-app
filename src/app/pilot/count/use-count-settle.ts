import { startTransition, useEffect, useState } from "react";
import type { CustodyScope } from "@/domains/custody/contract";
import type { PhysicalJournal } from "@/domains/custody/physical-recovery";
import { operationStorage } from "../service/use-physical-operation";
import { settleSentCount } from "./count-close";

/**
 * Marks the part of a recorded count as done when its numbers are no longer here, and says when that couldn't be saved.
 * `settled` is a new value after each try: the plan on screen was read before this ran, so it has to be read again.
 */
export function useCountSettle({ actorUserId, scope, journal, accessCurrent, refresh }: {
  actorUserId: string; scope: CustodyScope; journal: PhysicalJournal | null; accessCurrent: () => boolean; refresh: () => void;
}) {
  const [settled, setSettled] = useState<{ journal: PhysicalJournal; saved: boolean } | null>(null);
  useEffect(() => {
    if (!accessCurrent() || journal?.status !== "confirmed") return;
    const saved = settleSentCount(operationStorage(), actorUserId, scope, journal.request);
    startTransition(() => setSettled({ journal, saved }));
  }, [journal, actorUserId, scope, accessCurrent]);
  const planBehind = journal !== null && settled?.journal === journal && !settled.saved;
  function settleAgain() {
    if (!accessCurrent() || !journal || !planBehind || !settleSentCount(operationStorage(), actorUserId, scope, journal.request)) return;
    setSettled({ journal, saved: true }); refresh();
  }
  return { planBehind, settled, settleAgain };
}
