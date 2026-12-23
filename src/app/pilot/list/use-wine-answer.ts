"use client";

import { useEffect, useState } from "react";
import type { Sent } from "../setup/setup-api";
import { useSessionRevision } from "../setup/setup-api";
import type { Asked } from "./list-api";

type Read<T> = (asked: Asked, ids: readonly string[]) => Promise<Sent<T[]>>;

/**
 * One wine's rows for another screen, asked for by the person and venue that screen shows; `read` refuses an answer
 * for anyone else. Null while nothing true is known: another wine, venue or person never sees the last answer. It is
 * read again when someone comes back to the tab, and with `hideWhileChecking` it leaves the screen until then.
 */
export function useWineAnswer<T>(read: Read<T>, { businessId, venueId, accountId }: Asked, packageId: string, hideWhileChecking = false): { sent: Sent<T[]> | null; retry: () => void } {
  const session = useSessionRevision();
  const [attempt, setAttempt] = useState(0);
  const key = [businessId, venueId, accountId, packageId, attempt, session.changes, hideWhileChecking ? session.checks : ""].join(":");
  const [answer, setAnswer] = useState<{ key: string; sent: Sent<T[]> } | null>(null);
  useEffect(() => {
    let current = true;
    void read({ businessId, venueId, accountId }, [packageId]).then((sent) => { if (current) setAnswer({ key, sent }); });
    return () => { current = false; };
  }, [read, businessId, venueId, accountId, packageId, key, session.checks]);
  return { sent: answer?.key === key ? answer.sent : null, retry: () => setAttempt((value) => value + 1) };
}
