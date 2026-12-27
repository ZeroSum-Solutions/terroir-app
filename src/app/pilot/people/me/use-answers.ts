"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { flushSync } from "react-dom";

import { AGE_RULE, MEMBER_CONSENT, type MyMembership } from "@/domains/pilot/people/port";
import { useRetryOnReconnect } from "../../shell/connection-notice";
import type { Refused } from "../../setup/setup-api";
import { maybeDone, useCommand, wordsAfter } from "../use-command";
import type { Me } from "../use-me";
import { missingAnswer, WORDS, type Missing } from "./missing-answer";
import type { Heard, Times } from "./profile-form";

/** What a member can answer here. A yes and a no to the member terms are the two answers to one question. */
export type Answer = "age" | "yes" | "no";
type Joined = Extract<MyMembership, { state: "joined" }>;
const questionOf = (answer: Answer) => answer === "age" ? "age" : "consent";
/** The new terms, and the terms that were taken back, get the same yes. */
export const answerTo = (missing: Missing): Answer => missing === "age" ? "age" : "yes";
const isStored = (me: Joined, answer: Answer) => answer === "age" ? me.ageConfirmed : me.consent === (answer === "yes" ? "given" : "withdrawn");

export const TOOK_BACK = "You took back your agreement. Nobody else sees your profile or what you shared now, except moderators for something that was reported.";
export const MAY_ARRIVE = "Your other answer got no reply, and could still arrive. Look here again in a minute.";
/** An answer on its way. `until`: it was saved, and the first read after this one tells what is stored. */
type Sent = { answer: Answer; until?: MyMembership };
/** `rival`: the other answer to the same question was sent before and got no reply, so nobody knows how long this one stands. */
type Found = { answer: Answer; here: boolean; rival: boolean };
/** For so long a request without a reply can still arrive. The line above says so too. */
const ARRIVES_WITHIN = 60_000;
const lineOf = ({ answer, rival }: Found) => {
  const line = answer === "age" ? WORDS.age.done : answer === "yes" ? WORDS.outdated.done : rival ? "You took back your agreement." : TOOK_BACK;
  return rival ? `${line} ${MAY_ARRIVE}` : line;
};

const REPEATED = "What you sent before was saved.";
/**
 * Why an answer is not settled. `after`: what had no clear reply when it was sent. `repeat`: it was saved, but this read is not
 * newer than that, or is from the time in between.
 */
type Why = { answer: Answer } & ({ sent: Refused; after: Answer[] } | { repeat: MyMembership });
const wordsOf = (why: Why, read: MyMembership | null, isOpen: (answer: Answer) => boolean) => "sent" in why ? wordsAfter(why.after.some(isOpen), why.sent) : why.repeat === read ? REPEATED
  : why.answer === "no" ? `${REPEATED} You agreed again after that. To take it back now, press the button again.` : `${REPEATED} It changed after that, so we need your answer again.`;

/**
 * The questions on the profile page: what is stored, what was answered here and has no clear reply yet, and what to say about it.
 * One answer is on its way at a time, because the server keeps the one that arrives last.
 */
export function useAnswers(page: Me, { onSend, onSomeoneElse }: { onSend: () => void; /** `unknown`: an answer before the refused one still has no reply. */ onSomeoneElse: (message: string, unknown: boolean) => void }) {
  const { state, said, held, done, refresh } = page;
  const read = state.kind === "signed-in" ? state.me : null;
  /** Answers given since `read` came. They count until the next read, which may fail, so nobody is asked twice. */
  const [given, setGiven] = useState<{ read: MyMembership; age?: true; consent?: "given" | "withdrawn" } | null>(null);
  /** The profile that all of the following is about. */
  const [owner, setOwner] = useState<string | null>(null);
  /** What was sent and has no clear reply yet. */
  const [open, setOpen] = useState<Sent[]>([]);
  /** A yes or a no without a reply, from before the other one was sent. It can arrive last, and then it is the one that counts. */
  const [strays, setStrays] = useState<Sent[]>([]);
  /** Those of `strays` that had their minute, and the last read by then. The first one after it tells what came of them. */
  const [waited, setWaited] = useState<{ strays: Sent[]; read: MyMembership | null } | null>(null);
  const isAnyOpen = open.length > 0 || strays.length > 0, mayStray = strays.length > 0 && read !== null;
  const [whys, setWhys] = useState<Why[]>([]);
  const [last, setLast] = useState<Answer>("age");
  const { sending, run, forget } = useCommand(read?.accountId ?? "", (message) => onSomeoneElse(message, isAnyOpen));
  const latest = useRef({ read, held, forget }), lastConsent = useRef<Answer>(null);
  useEffect(() => { latest.current = { read, held, forget }; });
  useEffect(() => {
    if (!mayStray) return;
    const over = setTimeout(() => { setWaited({ strays, read: latest.current.read }); refresh(); }, ARRIVES_WITHIN);
    return () => clearTimeout(over);
  }, [mayStray, strays, refresh]);
  useRetryOnReconnect(isAnyOpen, refresh);

  const now = given?.read === read ? given : null;
  const me = read?.state !== "joined" || !now ? read
    : { ...read, ageConfirmed: now.age ?? read.ageConfirmed, consent: now.consent ?? read.consent };
  const missing = me?.state === "joined" ? missingAnswer(me) : null;
  const memberId = me?.state === "joined" ? me.profile.memberId : null;
  const heard = useMemo<Heard>(() => now ? { age: now.age, ...(now.consent === "given" && { consent: true }) }
    : read?.state === "joined" ? { ...(read.ageConfirmed && { age: true }), ...(read.consent === "given" && { consent: true }) } : {}, [now, read]);

  const isOpen = (answer: Answer) => [...open, ...strays].some((one) => one.answer === answer);

  /** The card on the page. It goes once its answer is stored, whether a reply or a read said so, and whoever gave it. */
  const [card, setCard] = useState<Missing | null>(null);
  /** The answer that was found to be stored last. `here`: it was sent from this page. */
  const [found, setFound] = useState<Found | null>(null);
  const [times, setTimes] = useState<Times>({ age: 0, consent: 0 });
  if (memberId !== null && owner !== memberId) {
    setOwner(memberId);
    setOpen([]);
    setStrays([]);
    setWhys([]);
    setCard(missing);
  } else if (me?.state === "joined") {
    const isSent = (answer: Answer) => open.some((one) => one.answer === answer);
    const shut = card && isStored(me, answerTo(card)) ? answerTo(card) : null;
    if (shut) setTimes({ ...times, [questionOf(shut)]: times[questionOf(shut)] + 1 });
    const stored = isSent("no") && isStored(me, "no") ? "no" : shut;
    const rival = stored === "yes" ? "no" : stored === "no" ? "yes" : null;
    const isOver = waited !== null && waited.strays === strays && waited.read !== read;
    if (stored) setFound({ answer: stored, here: isSent(stored), rival: !isOver && strays.some((one) => one.answer === rival) });
    // Nothing more can arrive, so the line says it plainly now. One that is over (`isPast`) stays away.
    else if (isOver && found?.rival && said?.text === lineOf(found) && isStored(me, found.answer)) setFound({ ...found, here: false, rival: false });
    if (card !== missing) setCard(missing);
    // The other answer is over too, unless it was sent after this one.
    const isPassed = (one: Sent) => one.answer === rival && (one.until !== undefined || strays.includes(one));
    const left = open.filter((one) => !isStored(me, one.answer) && !isPassed(one) && (one.until === undefined || one.until === read));
    if (left.length < open.length) setOpen(left);
    const adrift = strays.filter((one) => !isOver && !(open.includes(one) && isStored(me, one.answer)));
    if (adrift.length < strays.length) setStrays(adrift);
    // Whatever was said of an answer is over once it is stored.
    const unsettled = whys.filter((one) => !isStored(me, one.answer));
    if (unsettled.length < whys.length) setWhys(unsettled);
  }
  // Nobody reads what was said to someone else.
  if (me === null && whys.length > 0) setWhys([]);
  // The focus was in the card, or the person went on to the profile and is typing there. For an answer from another device
  // the line only shows: it may come when nothing had the focus, and would then scroll the page away. The same goes for one that
  // comes while the page is held, because the page gives the focus back to where it was.
  useEffect(() => {
    if (!found) return;
    // The same answer is a new one from here on, and not a repeat.
    if (found.answer === "age" || found.answer === lastConsent.current) latest.current.forget(questionOf(found.answer));
    done(lineOf(found), { takesFocus: found.here && latest.current.held === null && document.activeElement === document.body });
  }, [found, done]);

  /** Answers true when there is nothing to say where it was asked: it is settled, or the page is about someone else now. */
  async function send(answer: Answer, country = ""): Promise<boolean> {
    if (memberId === null) return true;
    const before = open, isIt = (one: { answer: Answer }) => one.answer === answer, after = [...open, ...strays].map((one) => one.answer);
    onSend();
    setLast(answer);
    setWhys(whys.filter((one) => questionOf(one.answer) !== questionOf(answer)));
    setOpen([...before.filter((one) => !isIt(one)), { answer }]);
    if (answer !== "age") {
      lastConsent.current = answer;
      const passed = before.filter((one) => questionOf(one.answer) === "consent" && !isIt(one) && one.until === undefined);
      if (passed.length > 0) setStrays([...strays.filter(isIt), ...passed]);
    }
    const sent = await (answer === "age"
      ? run("age", { kind: "confirm_age", age: { oldEnough: true, ruleVersion: AGE_RULE.version, country } })
      : run("consent", { kind: "set_consent", consent: { agreed: answer === "yes", version: MEMBER_CONSENT.version } }));
    const upTo = latest.current.read;
    if (!sent || upTo?.state !== "joined" || upTo.profile.memberId !== memberId) return true;
    refresh();
    // The first reply again, or one from before the newest read, tells what happened then. The next read tells what is stored. Only
    // an age is never taken back.
    if (sent.ok && !sent.data.replayed && (upTo === read || answer === "age")) {
      setGiven((earlier) => ({ ...(earlier?.read === upTo ? earlier : null), read: upTo, ...(answer === "age" ? { age: true } : { consent: answer === "yes" ? "given" : "withdrawn" }) }));
      return true;
    }
    flushSync(() => {
      if (sent.ok) setOpen((all) => all.map((one) => isIt(one) ? { ...one, until: upTo } : one));
      // A refusal says nothing about what was sent before it.
      else if (!maybeDone(sent)) setOpen((all) => all.flatMap((one) => isIt(one) ? before.filter(isIt) : [one]));
      setWhys((all) => [...all, { answer, ...(sent.ok ? { repeat: upTo } : { sent, after }) }]);
    });
    return false;
  }

  /** What the part that asks for `answer` needs. */
  const partOf = (answer: Answer) => {
    const why = whys.find((one) => one.answer === answer);
    return {
      sending: sending ? last === answer ? "this" : "other" : null, open: isOpen(answer), why: why ? wordsOf(why, read, isOpen) : null,
      onSend: (country?: string) => send(answer, country),
      /** Takes the words away, unless they are about an answer that still has no clear reply. */
      onHush: () => { if (!isOpen(answer)) setWhys((all) => all.filter((one) => one.answer !== answer)); },
    } as const;
  };
  return {
    me, missing, memberId, heard, times, partOf, open: isAnyOpen, nothingOpen: () => { setOpen([]); setStrays([]); },
    /** The question that the line says is answered is asked again. */
    isPast: me?.state === "joined" && found !== null && said?.text === lineOf(found) && !isStored(me, found.answer),
  };
}
export type Part = ReturnType<ReturnType<typeof useAnswers>["partOf"]>;
