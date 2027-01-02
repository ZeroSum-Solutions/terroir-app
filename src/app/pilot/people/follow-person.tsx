"use client";

import { useEffect, useRef, useState, type MouseEvent } from "react";

import { PressButton } from "@/components/terroir-ui/press-button";
import type { PersonPage, Relation } from "@/domains/pilot/people/port";
import { useJustChanged, useSettledPress } from "../safety/settled-press";
import type { Refused } from "../setup/setup-api";
import { AskEnding, ENDINGS } from "./ask-ending";
import { RefusedLine } from "./form-parts";
import { maybeDone, useCommand, wordsAfter } from "./use-command";
import { focusIsFree } from "./use-focus-trail";

type IFollow = Relation["iFollow"];
/** A press, with how it stood then. `of` is what the page had said, which may be older. */
type Press = { asked: "follow" | "unfollow"; from: IFollow; of: Relation };
/** The page says what was asked for. When the other person says yes meanwhile, that is no answer to taking a request back. */
const isDone = ({ asked, from, of }: Press, page: Relation) => page !== of && page.iFollow !== from && (asked === "follow" ? page.iFollow !== "no" : page.iFollow === "no" || from === "yes");

const ASKED = "You asked to follow them. They haven't answered yet.", FOLLOWS = "You follow them.";
const ENDED = { requested: "You took back your request.", yes: "You don't follow them any more." } as const;
const UNFOLLOW = ENDINGS.following;
/** About the reader or the person, and not about the press. The page finds out when it is read again, and says it in place of all this. */
const FOR_THE_PAGE = new Set(["SETUP_AUTH_REQUIRED", "SETUP_ACTOR_DISABLED", "PEOPLE_NOT_JOINED", "PEOPLE_AGE_NEEDED", "PEOPLE_NOT_FOUND"]);

/**
 * Follows the person whose page this is, takes a request back, or ends the follow. The page reads itself again after each change,
 * because the reader may see more or less then. `relation` is a new object after each of these reads.
 */
export function FollowPerson({ page: { person, detail }, relation, accountId, onChanged, onSomeoneElse }: {
  page: Pick<PersonPage, "person" | "detail">; relation: Relation; accountId: string;
  onChanged: () => void; onSomeoneElse: (message: string) => void;
}) {
  const slot = `follow:${person.memberId}`;
  const { sending, run, forget } = useCommand(accountId, onSomeoneElse);
  /** The server's answer to a press, until the page brings a newer one. */
  const [told, setTold] = useState<{ iFollow: IFollow; of: Relation } | null>(null);
  /** The last press without an answer: it may have been saved. `over`: the page has told since then. */
  const [lost, setLost] = useState<{ press: Press; why: Refused; over: boolean } | null>(null);
  /** The last refusal, until the reader has seen it and left the tab. */
  const [refused, setRefused] = useState<{ press: Press; why: Refused } | null>(null);
  const [ended, setEnded] = useState<string | null>(null);
  const [asking, setAsking] = useState(false);
  const newest = useRef(relation), part = useRef<HTMLDivElement>(null), main = useRef<HTMLButtonElement>(null);
  /** Set at once, so that a second press in the same moment changes nothing. */
  const busy = useRef(false), kept = useRef(false), wasAsking = useRef(false);
  const isTold = told?.of === relation, now = isTold ? told.iFollow : relation.iFollow;
  /** They asked, and the profile opened since then: now it needs no yes. */
  const opened = !isTold && now === "requested" && detail === "full";
  const name = now === "yes" ? UNFOLLOW.button : opened ? "Follow now" : now === "requested" ? "Take back your request" : detail === "full" ? "Follow" : "Ask to follow";
  // Ended from another device while the question was open.
  if (asking && now !== "yes") setAsking(false);
  if (lost && !lost.over && isDone(lost.press, relation)) setLost({ ...lost, over: true });
  if (refused && isDone(refused.press, relation)) setRefused(null);
  const isOpen = lost !== null && !lost.over;
  useEffect(() => { newest.current = relation; }, [relation]);
  useEffect(() => {
    // Not from where the reader has gone meanwhile. After an end, a second Enter must not follow again.
    if (!asking && wasAsking.current && focusIsFree()) (kept.current ? main : part).current?.focus();
    wasAsking.current = asking;
    kept.current = false;
  }, [asking]);
  // Someone who leaves the tab has read the refusal, and may put it right there.
  useEffect(() => {
    const leave = () => {
      // While the page checks who is here, nobody sees it.
      if (document.visibilityState !== "hidden" || part.current?.closest("[hidden]")) return;
      setRefused(null);
    };
    document.addEventListener("visibilitychange", leave);
    return () => document.removeEventListener("visibilitychange", leave);
  }, []);
  // A button that has just become another one takes no press, by touch or by key. Nor does a new page, for a double tap on the link to it.
  const settledPress = useSettledPress(null), justChanged = useJustChanged(`${name} ${asking}`);
  function guard(event: MouseEvent) {
    if (!justChanged()) { settledPress(event); return; }
    event.preventDefault();
    event.stopPropagation();
  }

  async function send(asked: Press["asked"]) {
    if (busy.current) return;
    busy.current = true;
    const press = { asked, from: now, of: relation };
    setEnded(null);
    // With the old key, the same press would get the old answer, and nothing would be done.
    if (lost?.over) forget(slot);
    const sent = await run(slot, { kind: asked, memberId: person.memberId });
    busy.current = false;
    if (!sent) return;
    if (sent.ok) {
      setLost(null);
      setRefused(null);
      setTold({ iFollow: sent.data.relation.iFollow, of: newest.current });
      if (asked === "unfollow" && now !== "no") setEnded(ENDED[now]);
      onChanged();
      return;
    }
    const forThePage = FOR_THE_PAGE.has(sent.code), unknown = !forThePage && maybeDone(sent);
    setRefused(unknown ? null : { press, why: sent });
    if (unknown) setLost({ press, why: { ...sent, message: wordsAfter(isOpen, sent) }, over: false });
    // The page may also tell whether it was saved.
    if (unknown || forThePage) onChanged();
    // A button that is switched off while it sends loses the focus.
    if (focusIsFree()) part.current?.focus();
  }

  const why = refused ? { ...refused.why, message: wordsAfter(isOpen, refused.why) } : isOpen ? lost.why : null;
  return (
    <div ref={part} tabIndex={-1} role="group" aria-label="Follow" className="grid justify-items-start gap-sm outline-none" onClickCapture={guard}>
      {why && !sending ? <RefusedLine refused={why} page={`/pilot/people?id=${person.memberId}`} /> : null}
      {asking ? (
        <AskEnding ending={UNFOLLOW} label={UNFOLLOW.button} who={<bdi className="font-medium">{person.displayName}</bdi>} busy={sending} sending={sending} onYes={() => void send("unfollow")} onKeep={() => { kept.current = true; setAsking(false); }} />
      ) : (
        <div className="flex flex-wrap items-center gap-sm">
          {/* Not `disabled` while it sends: the button would lose the focus, and its new name would not be read out. */}
          <PressButton ref={main} tone={now === "no" || opened ? "primary" : "secondary"} aria-disabled={sending || undefined}
            onClick={() => { if (now === "yes") setAsking(true); else void send(now === "no" || opened ? "follow" : "unfollow"); }}>
            {sending ? "Saving…" : name}
          </PressButton>
          {opened ? <PressButton disabled={sending} onClick={() => void send("unfollow")}>Take back your request</PressButton> : null}
          <p role="status" className="text-ink-soft">{sending ? "" : now === "yes" ? FOLLOWS : now === "requested" ? ASKED : ended}</p>
        </div>
      )}
    </div>
  );
}
