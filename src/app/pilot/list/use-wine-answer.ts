"use client";

import { useEffect, useRef, useState } from "react";
import type { Sent } from "../setup/setup-api";
import { useSessionRevision } from "../setup/setup-api";
import { accessLost, type Asked } from "./list-api";
import { useMinuteRead } from "./use-minute-read";

type Read<T> = (asked: Asked, ids: readonly string[]) => Promise<Sent<T[]>>;

/**
 * One wine's rows for another screen, asked for by the person and venue that screen shows; `read` refuses an answer
 * for anyone else. Null while nothing true is known: another wine, venue or person never sees the last answer, and it
 * leaves the screen while access is checked again. It is read again every minute; `old` is true once that failed.
 */
export function useWineAnswer<T>(read: Read<T>, { businessId, venueId, accountId }: Asked, packageId: string): { sent: Sent<T[]> | null; old: boolean; retry: () => void } {
  const session = useSessionRevision();
  const [attempt, setAttempt] = useState(0);
  const key = [businessId, venueId, accountId, packageId, attempt, session.changes, session.checks].join(":");
  const [answer, setAnswer] = useState<{ key: string; sent: Sent<T[]>; old: boolean } | null>(null);
  const shown = useRef(key);
  useEffect(() => {
    shown.current = key;
    void read({ businessId, venueId, accountId }, [packageId]).then((sent) => { if (shown.current === key) setAnswer({ key, sent, old: false }); });
    return () => { shown.current = ""; };
  }, [read, businessId, venueId, accountId, packageId, key]);
  const known = answer?.key === key ? answer : null;
  useMinuteRead(known !== null, async () => {
    const sent = await read({ businessId, venueId, accountId }, [packageId]);
    if (shown.current !== key) return;
    setAnswer((now) => sent.ok || accessLost(sent) || !now?.sent.ok ? { key, sent, old: false } : { ...now, old: true });
  });
  return { sent: known?.sent ?? null, old: known?.old ?? false, retry: () => setAttempt((value) => value + 1) };
}
