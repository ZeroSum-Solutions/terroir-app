"use client";

import { useCallback, useEffect, useRef, useState } from "react";

import { FEED_REFUSALS } from "@/domains/pilot/feed/port";
import { AGE_NEEDED } from "@/lib/pilot/age-contract";
import type { Refused } from "../people/form-parts";
import { focusIsFree } from "../people/use-focus-trail";
import type { Joined } from "./feed-frame";
import { useWhoAgain } from "../people/use-who-again";
import type { Sent } from "../setup/setup-api";
import { useRetryOnReconnect } from "../shell/connection-notice";

/** For an answer to another account than this page's: someone else signed in meanwhile. */
export const SOMEONE_ELSE: Refused = { code: "SETUP_AUTH_REQUIRED", message: FEED_REFUSALS.SETUP_AUTH_REQUIRED.message };
/** What only a visitor hears. This page reads for a member, so the session ended. */
const VISITOR = new Set<string>([AGE_NEEDED, "SAFETY_NOT_OPEN"]);
export const aboutWho = (why: Refused | null): Refused | null => why !== null && VISITOR.has(why.code) ? SOMEONE_ELSE : why;
const CLOSING = new Set<string>([...VISITOR, "FEED_NOT_FOUND", "SETUP_AUTH_REQUIRED", "SETUP_ACTOR_DISABLED", "PEOPLE_NOT_JOINED", "PEOPLE_AGE_NEEDED"]);
/** After such an answer nothing that was read before stays on screen. After any other fault it does. */
export const closes = ({ code }: Refused) => CLOSING.has(code);

type Page<R> = { accountId: string | null; body: { rows: R[]; next: string | null } };
/** Shows an answer now, or once the sheet that is open over the page is closed. Not when its `signal` has ended by then. */
export type Show = (name: string, signal: AbortSignal, apply: () => void) => void;
const atOnce: Show = (_name, _signal, apply) => apply();

/**
 * One list, as far as the reader has opened it. Each read starts at the top and replaces all of it, so what they may no longer see
 * goes, and nothing shows twice. Only a further page is put behind what is there. `me` is new after each check of who is here:
 * then all is read again. `read` and `show` stay the same between two draws.
 */
export function useRows<R>(read: (after: string | null, signal: AbortSignal) => Promise<Sent<Page<R>>>, me: Joined, show: Show = atOnce) {
  /** How many pages the reader has opened, and the read of a further one that is under way. */
  const wanted = useRef(1), further = useRef<AbortController | null>(null);
  const [turn, setTurn] = useState(0);
  const [shown, setShown] = useState<{ rows: R[]; next: string | null; pages: number } | null>(null);
  const [refused, setRefused] = useState<Refused | null>(null);
  const [growing, setGrowing] = useState(false);
  const askWho = useWhoAgain();

  const readOne = useCallback(async (after: string | null, signal: AbortSignal): Promise<{ page: Page<R>["body"] } | { why: Refused }> => {
    const sent = await read(after, signal);
    if (!sent.ok) return { why: sent };
    return sent.data.accountId === me.accountId ? { page: sent.data.body } : { why: SOMEONE_ELSE };
  }, [read, me]);
  const refuse = useCallback((why: Refused, signal: AbortSignal) => {
    const isAsked = askWho(aboutWho(why));
    show("rows", signal, () => {
      setGrowing(false);
      if (closes(why)) setShown(null);
      if (!isAsked) setRefused(why);
    });
  }, [askWho, show]);

  useEffect(() => {
    const controller = new AbortController(), { signal } = controller;
    further.current?.abort();
    void (async () => {
      let rows: R[] = [], next: string | null = null, pages = 0;
      do {
        const answer = await readOne(next, signal);
        if (signal.aborted) return;
        if ("why" in answer) { refuse(answer.why, signal); return; }
        rows = [...rows, ...answer.page.rows];
        next = answer.page.next;
        pages += 1;
      } while (pages < wanted.current && next !== null);
      askWho(null);
      show("rows", signal, () => { setRefused(null); setGrowing(false); setShown({ rows, next, pages }); });
    })();
    return () => controller.abort();
  }, [readOne, refuse, turn, askWho, show]);

  const readAgain = useCallback(() => setTurn((value) => value + 1), []);
  useRetryOnReconnect(refused !== null, readAgain);

  async function showMore() {
    if (shown === null || shown.next === null || growing) return;
    const controller = new AbortController(), { signal } = controller;
    further.current = controller;
    wanted.current = shown.pages + 1;
    setGrowing(true);
    setRefused(null);
    const answer = await readOne(shown.next, signal);
    if (signal.aborted) return;
    if ("why" in answer) {
      // The row that the next page starts after may be gone: only the top is sure.
      if (answer.why.code === "FEED_REQUEST_INVALID") readAgain(); else refuse(answer.why, signal);
      return;
    }
    show("rows", signal, () => { setGrowing(false); setShown({ rows: [...shown.rows, ...answer.page.rows], next: answer.page.next, pages: shown.pages + 1 }); });
  }
  return {
    shown, refused, readAgain,
    /** Further rows were asked for and are not here yet. */
    growing, showMore: () => void showMore(),
    /** Takes rows off the screen at once, and reads the list again. That read may fail, and they must not stay then. */
    drop: (isGone: (row: R) => boolean) => { setShown((last) => last && { ...last, rows: last.rows.filter((row) => !isGone(row)) }); readAgain(); },
  };
}

/** For the list itself. The pressed button lost the focus while it was busy, so it goes to the first of the further rows. */
export function useFirstNew(count: number, growing: boolean) {
  const list = useRef<HTMLUListElement>(null), before = useRef<number | null>(null);
  useEffect(() => {
    if (growing) { before.current ??= count; return; }
    const first = before.current === null ? null : list.current?.children[before.current];
    before.current = null;
    if (first instanceof HTMLElement && focusIsFree()) first.focus({ preventScroll: true });
  }, [count, growing]);
  return list;
}
