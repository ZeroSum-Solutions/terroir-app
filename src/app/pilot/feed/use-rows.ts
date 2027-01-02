"use client";

import { usePathname, useSearchParams } from "next/navigation";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";

import { FEED_REFUSALS, type Post } from "@/domains/pilot/feed/port";
import { AGE_NEEDED } from "@/lib/pilot/age-contract";
import type { Refused } from "../people/form-parts";
import { focusIsFree } from "../people/use-focus-trail";
import { useWhoAgain } from "../people/use-who-again";
import type { Sent } from "../setup/setup-api";
import { useRetryOnReconnect } from "../shell/connection-notice";
import { openPages } from "../story/open-pages";

/** For an answer to another account than this page's: someone else signed in meanwhile. */
export const SOMEONE_ELSE: Refused = { code: "SETUP_AUTH_REQUIRED", message: FEED_REFUSALS.SETUP_AUTH_REQUIRED.message };
/** What only a visitor hears. This page reads for a member, so the session ended. */
const VISITOR = new Set<string>([AGE_NEEDED, "SAFETY_NOT_OPEN"]);
export const aboutWho = (why: Refused | null): Refused | null => why !== null && VISITOR.has(why.code) ? SOMEONE_ELSE : why;
const CLOSING = new Set<string>([...VISITOR, "FEED_NOT_FOUND", "SETUP_AUTH_REQUIRED", "SETUP_ACTOR_DISABLED", "PEOPLE_NOT_JOINED", "PEOPLE_AGE_NEEDED"]);
/** After such an answer nothing that was read before stays on screen. After any other fault it does. */
export const closes = ({ code }: Refused) => CLOSING.has(code);

type Page<R> = { accountId: string | null; body: { rows: R[]; next: string | null } };
export type Read<R> = (after: string | null, signal: AbortSignal) => Promise<Sent<Page<R>>>;
export type ReadPosts = Read<Post>;
/** Shows an answer now, or once the sheet that is open over the page is closed. Not when its `signal` has ended by then. */
export type Show = (name: string, signal: AbortSignal, apply: () => void) => void;
export const atOnce: Show = (_name, _signal, apply) => apply();
/** `about` says which refusals are about who is here. With a name in `kept`, the list opens as far again after the browser's Back. */
export type Options = { show?: Show; about?: typeof aboutWho; kept?: string };

/** How far the list with this name was open at this place in the browser's history, or null for a list without a name. */
export function useOpenPages(list: string | undefined) {
  // As the page was drawn: with the cellar that some links name, and not yet the next page that the browser may be at already.
  const pathname = usePathname(), asked = useSearchParams()?.toString() ?? "";
  return useMemo(() => list === undefined ? null : openPages(list, `${pathname}?${asked}`), [list, pathname, asked]);
}

/**
 * One list, as far as the reader has opened it. Each read starts at the top and replaces all of it, so what they may no longer see
 * goes, and nothing shows twice. Only a further page is put behind what is there. `me` is new after each check of who is here:
 * then all is read again. `read` and the options stay the same between two draws. Another `read` is another list: nothing of the one
 * before stays, and it starts with one page, or as far as it is kept.
 */
export function useRows<R>(read: Read<R>, me: { accountId: string | null }, { show = atOnce, about = aboutWho, kept }: Options = {}) {
  const opened = useOpenPages(kept);
  /** How many pages the reader has opened, and the one read that is under way: all of it from the top, or a further page. */
  const wanted = useRef(1), reading = useRef<{ controller: AbortController; isWhole: boolean } | null>(null);
  const [turn, setTurn] = useState(0);
  const [shown, setShown] = useState<{ rows: R[]; next: string | null; pages: number } | null>(null);
  const [refused, setRefused] = useState<Refused | null>(null);
  const [growing, setGrowing] = useState(false);
  const askWho = useWhoAgain();
  const [list, setList] = useState(() => read), lastRead = useRef(read);
  if (list !== read) { setList(() => read); setShown(null); setRefused(null); setGrowing(false); }

  // At once and not with the next draw, so no answer from before a block or a delete can still come through.
  const stop = useCallback(() => { reading.current?.controller.abort(); reading.current = null; }, []);
  // The effect below may run only after the other list is on screen. An answer for this one must not come in between.
  useLayoutEffect(() => stop, [read, stop]);
  const readAgain = useCallback(() => { stop(); setTurn((value) => value + 1); }, [stop]);

  const readOne = useCallback(async (after: string | null, signal: AbortSignal): Promise<{ page: Page<R>["body"] } | { why: Refused }> => {
    const sent = await read(after, signal);
    if (!sent.ok) return { why: sent };
    return sent.data.accountId === me.accountId ? { page: sent.data.body } : { why: SOMEONE_ELSE };
  }, [read, me]);
  const refuse = useCallback((why: Refused, signal: AbortSignal) => {
    const isAsked = askWho(about(why));
    const apply = () => {
      reading.current = null;
      setGrowing(false);
      if (closes(why)) setShown(null);
      if (!isAsked) setRefused(why);
    };
    // What is closed goes at once, also with an open sheet over it.
    if (closes(why)) apply(); else show("rows", signal, apply);
  }, [askWho, show, about]);

  useEffect(() => {
    stop();
    if (lastRead.current !== read) { lastRead.current = read; wanted.current = 1; }
    const controller = new AbortController(), { signal } = controller;
    reading.current = { controller, isWhole: true };
    wanted.current = Math.max(wanted.current, opened?.before() ?? 1);
    void (async () => {
      let rows: R[] = [], next: string | null = null, pages = 0;
      // Even the first time, all of it shows at once: rows that came by themselves later would move the reader and what they are doing.
      do {
        const answer = await readOne(next, signal);
        if (signal.aborted) return;
        if ("why" in answer) { refuse(answer.why, signal); return; }
        rows = [...rows, ...answer.page.rows];
        next = answer.page.next;
        pages += 1;
      } while (pages < wanted.current && next !== null);
      askWho(null);
      show("rows", signal, () => { reading.current = null; setRefused(null); setGrowing(false); setShown({ rows, next, pages }); opened?.keep(pages); });
    })();
    return stop;
  }, [read, readOne, refuse, turn, askWho, show, stop, opened]);
  useRetryOnReconnect(refused !== null && refused.code !== "FEED_NOT_FOUND", readAgain);

  async function showMore() {
    if (shown === null || shown.next === null || growing || reading.current?.isWhole === false) return;
    wanted.current = shown.pages + 1;
    setGrowing(true);
    setRefused(null);
    // What is on screen is being replaced, so nothing goes behind it now: the new read brings the further page too.
    // The placeholder turns a second press in this moment away; the new read clears it.
    if (reading.current) { readAgain(); reading.current = { controller: new AbortController(), isWhole: false }; return; }
    const controller = new AbortController(), { signal } = controller;
    reading.current = { controller, isWhole: false };
    const answer = await readOne(shown.next, signal);
    if (signal.aborted) return;
    if ("why" in answer) {
      // The row that the next page starts after may be gone: only the top is sure.
      if (answer.why.code === "FEED_REQUEST_INVALID") readAgain(); else refuse(answer.why, signal);
      return;
    }
    show("rows", signal, () => { reading.current = null; setGrowing(false); setShown({ rows: [...shown.rows, ...answer.page.rows], next: answer.page.next, pages: shown.pages + 1 }); opened?.keep(shown.pages + 1); });
  }
  return {
    shown, refused, readAgain,
    /** Further rows were asked for and are not here yet. */
    growing, showMore: () => void showMore(),
    /** Takes rows off the screen at once, and reads the list again. That read may fail, and they must not stay then. */
    drop: (isGone: (row: R) => boolean) => { setShown((last) => last && { ...last, rows: last.rows.filter((row) => !isGone(row)) }); readAgain(); },
  };
}

/** For the list itself. The pressed button lost the focus while it was busy, so it goes to the first of the further rows, or to the list. */
export function useFirstNew(count: number, growing: boolean) {
  const list = useRef<HTMLUListElement>(null), before = useRef<number | null>(null);
  useEffect(() => {
    if (growing) { before.current ??= count; return; }
    if (before.current === null) return;
    const first = list.current?.children[before.current];
    before.current = null;
    if (focusIsFree()) (first instanceof HTMLElement ? first : list.current)?.focus({ preventScroll: true });
  }, [count, growing]);
  return list;
}
