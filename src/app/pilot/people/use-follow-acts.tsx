"use client";

import { useEffect, useRef, useState, type ReactNode, type RefObject } from "react";

import type { MyMembership } from "@/domains/pilot/people/port";
import { AGAIN, BEFORE, DONE, OVER, unsure, Who, type FollowAct, type Says } from "./follow-words";
import type { Refused } from "./form-parts";
import type { FollowView } from "./people-api";
import { maybeDone, useCommand } from "./use-command";
import { samePerson, type FollowItem, type Shown } from "./use-follow-list";

/** Something that was sent about one person in one list. Only a list that is read in a later turn tells more. */
type About = { item: FollowItem; view: FollowView; turn: number };
/** What was said, and whether the reader has seen it and left the tab since. */
type Read = { read: boolean };
/** What is known of it. `past`: a later read had the person in that list, so what is said was before that. `again`: the last one had. */
type Known = About & Read & { says: Says; past: boolean; again: boolean };
/** It got no answer. `there`: a later read still had the person in that list, so nothing has come of it yet. */
type Open = About & { there: boolean };
type State = { known: Known[]; refused: (Refused & Read) | null; open: Open[] };
export type Line = { key: string; ok: boolean; text: ReactNode } | { key: string; refused: Refused };

type Joined = Extract<MyMembership, { state: "joined" }>;
/** What asks for an answer stands until it is given. Any other refusal was about the lists of that moment, so it goes once it was read. */
const stands = ({ code, read }: Refused & Read, me: Joined) =>
  code === "PEOPLE_CONSENT_NEEDED" ? me.consent !== "given" : code === "PEOPLE_AGE_NEEDED" ? !me.ageConfirmed : !read;

const slotOf = ({ person }: FollowItem) => `follow:${person.state === "former" ? "" : person.memberId}`;

/** The person's row in a list that was read. Null when new rows may have moved it to a part that isn't open. */
function findIn({ people, next }: Shown, item: FollowItem): FollowItem | "gone" | null {
  const row = people.find((one) => samePerson(one, item)), last = people.at(-1);
  if (row) return row;
  return next !== null && (!last || Date.parse(last.since) >= Date.parse(item.since)) ? null : "gone";
}

/**
 * Sends the reader's answers about the people in their lists, one at a time, and keeps what is known of the last one. A send
 * without an answer stays open, beside whatever comes after it, until a read of its list or a later answer about the same
 * person there tells what became of it. `me` is new after each check of who is here, and `place` is where the lines are shown.
 */
export function useFollowActs(me: Joined, place: RefObject<HTMLElement | null>, onSomeoneElse: (message: string, unknown: boolean) => void) {
  const [state, setState] = useState<State>({ known: [], refused: null, open: [] });
  const [acting, setActing] = useState<{ item: FollowItem; what: FollowAct } | null>(null);
  // Answers and lists come in any order, and each goes on from what the one before it left.
  const latest = useRef(state), busy = useRef<FollowItem | null>(null);
  function tell(next: Partial<State>) { latest.current = { ...latest.current, ...next }; setState(latest.current); }
  const { sending, run, forget } = useCommand(me.accountId, (message) => onSomeoneElse(message, latest.current.open.length > 0));

  // Someone who comes back to the tab has read what was said before, and a name in it may be hidden since then.
  useEffect(() => {
    const leave = () => {
      // While the page checks who is here, nobody sees the lines.
      if (document.visibilityState !== "hidden" || !place.current || place.current.closest("[hidden]")) return;
      const { known, refused } = latest.current;
      tell({ known: known.map((one) => ({ ...one, read: true })), refused: refused && { ...refused, read: true } });
    };
    document.addEventListener("visibilitychange", leave);
    return () => document.removeEventListener("visibilitychange", leave);
  }, [place]);
  const lastMe = useRef(me);
  useEffect(() => {
    if (lastMe.current === me) return;
    lastMe.current = me;
    const { known, refused } = latest.current;
    tell({ known: known.filter(({ read }) => !read), refused: refused && stands(refused, me) ? refused : null });
  }, [me]);

  function heard(shown: Shown) {
    const { known, open } = latest.current;
    const says = (one: About) => one.view === shown.view && shown.turn > one.turn ? findIn(shown, one.item) : null;
    const settled: Known[] = [], still: Open[] = [];
    for (const one of open) {
      // While the same person is being answered again, that answer comes first.
      const row = busy.current && samePerson(busy.current, one.item) ? null : says(one);
      if (row === null || (row !== "gone" && row.since === one.item.since)) {
        still.push(row ? { ...one, item: row, there: true } : one);
        continue;
      }
      // With another date it is a new row of the same person, and the one that was answered is over all the same.
      const again = row !== "gone";
      settled.push({ ...one, item: again ? row : one.item, says: OVER[one.view], past: again, again, read: false });
      // The next answer about them is a new one. With the old key it would get the old reply, and nothing would be done.
      forget(slotOf(one.item));
    }
    const seen = known.map((one) => {
      const row = says(one);
      return row === null ? one : row === "gone" ? { ...one, again: false } : { ...one, item: row, past: true, again: true };
    });
    tell({ known: [...seen, ...settled], open: still });
  }

  /**
   * True when the row is over, and false when only a read can tell. Null when there is nothing to say here. `turn` is asked
   * for once the answer is there: a list that was asked for before it says nothing about it.
   */
  async function act(item: FollowItem, what: FollowAct, view: FollowView, turn: () => number): Promise<boolean | null> {
    if (item.person.state === "former" || busy.current) return null;
    const { memberId } = item.person, slot = slotOf(item);
    const isOpen = (one: Open) => one.view === view && samePerson(one.item, item);
    // They asked again since the answer that got no reply. This one is about the new row, so it is no repeat.
    if (latest.current.open.some((one) => isOpen(one) && one.item.since !== item.since)) forget(slot);
    busy.current = item;
    setActing({ item, what });
    tell({ known: [], refused: null });
    const sent = await (what === "accept" || what === "refuse"
      ? run(slot, { kind: "answer_follow", memberId, accept: what === "accept" }) : run(slot, { kind: what, memberId }));
    busy.current = null;
    setActing(null);
    if (!sent) return null;
    const about = { item, view, turn: turn() }, { open } = latest.current;
    const before = open.find(isOpen), others = open.filter((one) => one !== before);
    if (maybeDone(sent)) { tell({ open: [...others, { ...about, there: false }] }); return false; }
    if (sent.ok) {
      // A repeat brings back the first answer. They may have asked again since then, and that is still to be answered.
      const { replayed } = sent.data;
      tell({ known: [{ ...about, says: replayed ? BEFORE : DONE[what], past: false, again: false, read: false }], open: others });
      return !replayed;
    }
    // Answered on another device or by a send whose answer was lost, or taken back. Either way the row is over.
    const gone = sent.code === "PEOPLE_REQUEST_GONE";
    if (gone && before) tell({ known: [{ ...about, says: OVER[view], past: false, again: false, read: false }], open: others });
    else tell({ refused: { ...sent, read: false } });
    return gone;
  }

  return {
    act, acting, sending, heard,
    /** Something was sent and nobody knows yet what became of it. */
    unknown: sending || state.open.length > 0,
    /** Another list is opened. What is known has been read, and what is not known stays. */
    turnTo: () => tell({ known: [], refused: null }),
    lines: (view: FollowView): Line[] => [
      ...(state.refused ? [{ key: "refused", refused: state.refused }] : []),
      ...state.known.map((one) => ({ key: `known ${one.view} ${slotOf(one.item)}`, ok: true, text: <>{one.says(<Who item={one.item} />, one.past)}{one.again ? AGAIN[one.view] : ""}</> })),
      // While someone is being answered again, nothing is said about the time before.
      ...state.open.filter((one) => !acting || !samePerson(acting.item, one.item)).map((one) => ({ key: `open ${one.view} ${slotOf(one.item)}`, ok: false, text: unsure(<Who item={one.item} />, one.view, one.there, one.view === view) })),
    ],
  };
}
