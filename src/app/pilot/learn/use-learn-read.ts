"use client";

import { useRouter } from "next/navigation";
import { useCallback, useEffect, useRef, useState, type RefObject } from "react";

import type { LearnQuery, LearnRead } from "@/domains/pilot/learn/port";
import { AGE_NEEDED } from "@/lib/pilot/age-contract";
import { askForAge } from "@/lib/pilot/age-visit";
import { confirmAccount, recheckAccount, sessionCount } from "@/lib/pilot/page-account";

import { useSessionRevision } from "../setup/setup-api";
import { useRetryOnReconnect } from "../shell/connection-notice";
import { readLearn, type LearnProblem } from "./learn-api";

type Shown<Q extends LearnQuery> = { subject: string; check: number; accountId: string | null; body: LearnRead<Q["view"]> };
/** `pressed`: the person asked for it, so they go on at the words of it. */
type Trouble = LearnProblem & { subject: string; pressed: boolean };
/** The row the person goes on at, once for each answer they asked for. */
type GoOn = { row: number };
/** The server says of a read by itself that nobody is signed in here. */
const saysNobody = (code: LearnProblem["code"]) => code === "SETUP_AUTH_REQUIRED" || code === AGE_NEEDED;
const openSheetIn = (part: RefObject<Element | null> | undefined) => part?.current?.querySelector<HTMLDialogElement>("dialog[open]");

/**
 * One read of Learn, for a visitor and for anyone signed in. A lesson is for everyone, so what is on screen stays while a
 * return to the tab asks again; `confirmed` is false meanwhile, and what is the reader's own is hidden then. Another person
 * starts it over. After a refusal nothing of it stays, but a sheet that is open in `sheets` is closed by the person first, because
 * they may have typed in it. A button is gone when its answer comes, so `goOn` and `problem.pressed` say where the person who
 * pressed it goes on. An answer nobody pressed for says neither.
 */
export function useLearnRead<Q extends LearnQuery>(query: Q, { sheets }: { sheets?: RefObject<Element | null> } = {}) {
  const router = useRouter();
  const session = useSessionRevision();
  const asked = JSON.stringify(query);
  const subject = `${session.changes} ${asked}`;
  const [shown, setShown] = useState<Shown<Q> | null>(null);
  const [trouble, setTrouble] = useState<Trouble | null>(null);
  const [loading, setLoading] = useState(true);
  const reading = useRef<AbortController | null>(null);
  const doubted = useRef(false);
  /** The person pressed for it, until it is answered. */
  const asking = useRef(false);
  const [goOn, setGoOn] = useState<GoOn | null>(null);
  const check = session.checks;

  const read = useCallback(async (): Promise<void> => {
    reading.current?.abort();
    const stop = new AbortController();
    reading.current = stop;
    const started = sessionCount();
    setLoading(true);
    setTrouble(null);
    try {
      const sent = await readLearn(JSON.parse(asked) as Q, stop.signal);
      // A session change counts at once, and stops this read only when the page draws again.
      if (stop.signal.aborted || started !== sessionCount()) return;
      if (!sent.ok) {
        // The sign-in ended, so the rest of the page asks again who is here. Once, or a page that keeps being refused would never stop.
        // Until then what is on screen stays, because they may still be signed in.
        const ended = sent.code === "SETUP_AUTH_REQUIRED", rechecks = ended && !doubted.current;
        doubted.current = ended;
        if (rechecks) { recheckAccount(); return; }
        const open = sent.code === "unknown" ? null : openSheetIn(sheets);
        // The button that opened it goes too, so the person goes on at what is said then.
        if (open) asking.current = true;
        if (open && !saysNobody(sent.code)) {
          // A refusal names nobody, and what is typed in the sheet is for nobody else to see.
          const who = await readLearn({ view: "lessons" }, stop.signal);
          if (stop.signal.aborted || started !== sessionCount()) return;
          if (who.ok && who.accountId !== null && !confirmAccount(who.accountId)) return;
          const nobody = who.ok ? who.accountId === null : saysNobody(who.code);
          // They may have closed it meanwhile, or closed it and opened it again.
          const sheet = nobody ? null : openSheetIn(sheets);
          if (sheet) { sheet.addEventListener("close", recheckAccount, { once: true, signal: stop.signal }); return; }
        }
        // The age page opens and comes back here.
        if (askForAge(sent.code, router)) return;
        if (sent.code !== "unknown") setShown(null);
        reading.current = null;
        setTrouble({ ...sent, subject, pressed: asking.current });
        asking.current = false;
        setLoading(false);
        return;
      }
      // Someone else than before starts every screen over, through the session event.
      if (sent.accountId !== null && !confirmAccount(sent.accountId)) return;
      doubted.current = false;
      setShown({ subject, check, accountId: sent.accountId, body: sent.body });
    } catch {
      // Stopped by a newer read, or because the page was left.
      return;
    }
    reading.current = null;
    setLoading(false);
    if (asking.current) setGoOn({ row: 0 });
    asking.current = false;
  }, [asked, subject, check, router, sheets]);

  /** The newest read, also for a caller from before a return to the tab: an older one would not count as confirmed. */
  const newest = useRef(read);
  useEffect(() => { newest.current = read; }, [read]);
  /** For a button. The rest of the page asks again who is here too. */
  const ask = useCallback(() => {
    asking.current = true;
    recheckAccount();
  }, []);

  useEffect(() => {
    let left = false;
    queueMicrotask(() => { if (!left) void read(); });
    return () => { left = true; reading.current?.abort(); reading.current = null; };
  }, [read]);

  const now = shown?.subject === subject ? shown : null;
  const problem = trouble?.subject === subject ? trouble : null;
  useRetryOnReconnect(problem?.code === "unknown", () => void newest.current());
  return {
    /** Null until the first answer, and after a refusal. */ body: now?.body ?? null, accountId: now?.accountId ?? null,
    confirmed: now?.check === check, loading, problem, ask, goOn,
  };
}
