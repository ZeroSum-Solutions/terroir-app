"use client";

import { useEffect, useRef, useState, type MouseEvent } from "react";

import { PressButton } from "@/components/terroir-ui/press-button";
import type { PersonPage, Relation } from "@/domains/pilot/people/port";
import { useJustChanged, useSettledPress } from "../safety/settled-press";
import { AskEnding, ENDINGS } from "./ask-ending";
import { RefusedLine, type Refused } from "./form-parts";
import { maybeDone, useCommand, wordsAfter } from "./use-command";
import { focusIsFree } from "./use-focus-trail";

type IFollow = Relation["iFollow"];
/**
 * Why the last press did not work. `unknown`: it, or one before it, got no answer, so it may have been saved. `known`: the page
 * tells since then that it was. `from` is how it stood when it was pressed, and `of` what the page had said.
 */
type Problem = { kind: "refused" | "unknown" | "known"; refused: Refused; asked: "follow" | "unfollow"; from: IFollow; of: Relation };
/** The page says what was asked for. When the other person said yes or no meanwhile, that tells nothing about the press. */
const isDone = ({ asked, from, of }: Problem, page: Relation) => page !== of && (asked === "unfollow" ? page.iFollow === "no" : page.iFollow !== "no" && page.iFollow !== from);

const ASKED = "You asked to follow them. They haven't answered yet.", FOLLOWS = "You follow them.";
const OVER = { requested: "You took back your request.", yes: "You don't follow them any more." } as const;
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
  const [problem, setProblem] = useState<Problem | null>(null);
  const [over, setOver] = useState<string | null>(null);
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
  if (problem && problem.kind !== "known" && isDone(problem, relation)) setProblem({ ...problem, kind: "known" });
  useEffect(() => { newest.current = relation; }, [relation]);
  useEffect(() => {
    // Not from where the reader has gone meanwhile. After an end, a second Enter must not follow again.
    if (!asking && wasAsking.current && focusIsFree()) (kept.current ? main : part).current?.focus();
    wasAsking.current = asking;
    kept.current = false;
  }, [asking]);
  // Someone who leaves the tab has read why it was refused, and may put it right there.
  useEffect(() => {
    const leave = () => {
      // While the page checks who is here, nobody sees it.
      if (document.visibilityState !== "hidden" || part.current?.closest("[hidden]")) return;
      setProblem((last) => last?.kind === "refused" ? null : last);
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

  async function send(asked: Problem["asked"]) {
    if (busy.current) return;
    busy.current = true;
    const from = now, of = relation, earlier = problem?.kind === "unknown";
    setOver(null);
    // With the old key, the same press would get the old answer, and nothing would be done.
    if (problem?.kind === "known") forget(slot);
    const sent = await run(slot, { kind: asked, memberId: person.memberId });
    busy.current = false;
    if (!sent) return;
    if (sent.ok) {
      setProblem(null);
      setTold({ iFollow: sent.data.relation.iFollow, of: newest.current });
      if (asked === "unfollow" && from !== "no") setOver(OVER[from]);
      onChanged();
      return;
    }
    const forThePage = FOR_THE_PAGE.has(sent.code), unknown = !forThePage && maybeDone(sent);
    setProblem({ kind: unknown || earlier ? "unknown" : "refused", refused: { code: sent.code, message: wordsAfter(earlier, sent) }, asked, from, of });
    // The page may also tell whether it was saved.
    if (unknown || forThePage) onChanged();
    // A button that is switched off while it sends loses the focus.
    if (focusIsFree()) part.current?.focus();
  }

  const shown = problem && !sending && problem.kind !== "known" ? problem.refused : null;
  return (
    <div ref={part} tabIndex={-1} role="group" aria-label="Follow" className="grid justify-items-start gap-sm outline-none" onClickCapture={guard}>
      {shown ? <RefusedLine refused={shown} page={`/pilot/people?id=${person.memberId}`} /> : null}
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
          <p role="status" className="text-ink-soft">{sending ? "" : now === "yes" ? FOLLOWS : now === "requested" ? ASKED : over}</p>
        </div>
      )}
    </div>
  );
}
