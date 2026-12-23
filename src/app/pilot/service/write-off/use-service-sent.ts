"use client";

import { startTransition, useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { AvailabilityReadState } from "@/domains/custody/availability";
import type { CustodyScope } from "@/domains/custody/contract";
import type { PhysicalJournal } from "@/domains/custody/physical-recovery";
import { markOpen, markStage, parseSent, sentRaw, syncNeeded, syncSent, unanswered, withAnswers, type SentRecord, type SentStorage } from "@/domains/custody/service-sent";
import { takeStockTurn } from "@/domains/custody/stock-turn";

export function sentStorage(): SentStorage | null { try { return window.localStorage; } catch { return null; } }

/** The operations kept on this device, always as stored now, with the answers the journal shown here adds. */
export function useServiceSent(actorUserId: string, { actorId, tenantId, venueId }: CustodyScope, journal: PhysicalJournal | null) {
  const scope = useMemo(() => ({ actorId, tenantId, venueId }), [actorId, tenantId, venueId]);
  const owner = `${actorUserId}:${actorId}:${tenantId}:${venueId}`;
  const snapshot = useCallback(() => { try { return sentRaw(sentStorage(), actorUserId, scope); } catch { return "[]"; } }, [actorUserId, scope]);
  const [stored, setStored] = useState(() => ({ owner, raw: snapshot() }));
  if (stored.owner !== owner) setStored({ owner, raw: snapshot() });
  const raw = stored.owner === owner ? stored.raw : "[]";
  /** Reads again after this window changes a record: the browser only tells the others. */
  const changed = useCallback(() => setStored(shown => { const next = snapshot(); return shown.owner === owner && shown.raw === next ? shown : { owner, raw: next }; }), [owner, snapshot]);
  useEffect(() => { window.addEventListener("storage", changed); return () => window.removeEventListener("storage", changed); }, [changed]);
  const read = useMemo(() => parseSent(raw, actorUserId, scope), [raw, actorUserId, scope]);
  // The journal has one place, so its answer is copied before anything else takes it, in turn with the other tabs.
  useEffect(() => {
    let gone = false;
    void (async () => {
      try {
        if (!syncNeeded(sentStorage(), actorUserId, scope)) return;
        const turn = await takeStockTurn(actorUserId, scope);
        try { if (!gone && turn.state === "held") syncSent(sentStorage(), actorUserId, scope); } finally { turn.release(); }
        if (!gone) startTransition(changed);
      } catch { /* The next send copies it first, or isn't sent. */ }
    })();
    return () => { gone = true; };
  }, [actorUserId, scope, journal, changed]);
  const records = useMemo(() => withAnswers(read.records, journal), [read, journal]);
  const open = records.find(markOpen) ?? null;
  return { records, changed, unreadable: read.unreadable.length > 0, open, stage: open ? markStage(open, journal) : null,
    /** Sent before the last request, or from another tab, and never answered. */
    orphans: records.filter(record => unanswered(record) && record.request.operationKey !== journal?.request.operationKey) };
}

/**
 * “Record pour on the house” is one confirmed choice with two requests: the mark names the recorded pour, so it follows
 * once stock has reloaded. It goes by itself only in the window that confirmed it, right after that first reload.
 * If the reload fails or anything is in the way, a person presses it.
 */
export function useMarkAfterPour({ open, stage, busy, readState, blocker, send }: {
  open: SentRecord | null; stage: string | null; busy: boolean; readState: AvailabilityReadState; blocker: string | null; send: () => Promise<void>;
}) {
  const [armed, setArmed] = useState<string | null>(null);
  const sent = useRef<string | null>(null);
  const waiting = busy || readState === "refreshing", ready = !!armed && !waiting && !blocker && stage === "unsent" && open?.mark?.operationKey === armed;
  if (armed && !waiting && !ready) setArmed(null);
  useEffect(() => {
    if (!ready || !armed || sent.current === armed) return;
    sent.current = armed;
    void send().finally(() => setArmed(null));
  });
  return { armed: !!armed, arm: setArmed };
}
