"use client";

import { useCallback, useEffect, useRef, useState } from "react";

import { PEOPLE_REFUSALS, type FollowList, type MyMembership } from "@/domains/pilot/people/port";
import { useRetryOnReconnect } from "../shell/connection-notice";
import type { Refused } from "./form-parts";
import { readFollows, type FollowView } from "./people-api";
import { useWhoAgain } from "./use-who-again";

export type FollowItem = FollowList["people"][number];
export type Shown = { view: FollowView; people: FollowItem[]; next: string | null; pages: number; /** The `turn` it was read in. */ turn: number };

export const samePerson = (one: FollowItem, other: FollowItem) =>
  one.person.state !== "former" && other.person.state !== "former" && one.person.memberId === other.person.memberId;
/** For an answer to another account than this page's: someone else signed in meanwhile. */
const SOMEONE_ELSE: Refused = { code: "SETUP_AUTH_REQUIRED", message: PEOPLE_REFUSALS.SETUP_AUTH_REQUIRED.message };

/**
 * One of the reader's own lists, as far as they have opened it. Each read starts at the top and replaces all of it, so a name
 * that is hidden since then goes, and nobody shows twice. `me` is new after each check of who is here: then it is read again.
 * `onRead` hears of each list that was read.
 */
export function useFollowList(view: FollowView, me: Extract<MyMembership, { state: "joined" }>, onRead: (shown: Shown) => void) {
  const [wanted, setWanted] = useState({ view, pages: 1 });
  const [turn, setTurn] = useState(0);
  const [shown, setShown] = useState<Shown | null>(null);
  const [failed, setFailed] = useState<Refused | null>(null);
  // Another list starts at its first page, and without what went wrong in the one before.
  if (wanted.view !== view) { setWanted({ view, pages: 1 }); setFailed(null); }
  const { pages } = wanted;
  const askWho = useWhoAgain(), heard = useRef(onRead);
  useEffect(() => { heard.current = onRead; });

  useEffect(() => {
    const controller = new AbortController();
    void (async () => {
      let people: FollowItem[] = [], next: string | null = null;
      for (let page = 0; page < pages && (page === 0 || next !== null); page += 1) {
        const sent = await readFollows(view, next, controller.signal);
        if (controller.signal.aborted) return;
        if (!sent.ok || sent.data.accountId !== me.accountId) {
          const refused = sent.ok ? SOMEONE_ELSE : sent;
          if (!askWho(refused)) setFailed(refused);
          return;
        }
        people = [...people, ...sent.data.people];
        next = sent.data.nextCursor;
      }
      askWho(null);
      setFailed(null);
      const read = { view, people, next, pages, turn };
      setShown(read);
      heard.current(read);
    })();
    return () => controller.abort();
  }, [view, me, pages, turn, askWho]);

  const readAgain = useCallback(() => setTurn((value) => value + 1), []);
  useRetryOnReconnect(failed !== null, readAgain);
  const now = shown?.view === view ? shown : null;
  return {
    shown: now, refused: failed, turn, readAgain,
    /** Earlier rows were asked for and are not here yet. */
    growing: now !== null && now.pages < pages,
    showMore: () => setWanted({ view, pages: (now?.pages ?? 0) + 1 }),
    /** Takes out a row that is over, before the next read says so. The same person may be in another list, and stays there. */
    drop: (gone: FollowItem, from: FollowView) =>
      setShown((last) => last?.view === from ? { ...last, people: last.people.filter((item) => !samePerson(item, gone)) } : last),
  };
}
