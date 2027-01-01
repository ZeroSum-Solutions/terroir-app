"use client";

import { useEffect, useEffectEvent, useLayoutEffect, useRef, useState, type FormEvent, type ReactNode } from "react";
import { useRouter } from "next/navigation";

import { PressButton } from "@/components/terroir-ui/press-button";
import { requestWorkspaceNavigation } from "@/lib/pilot/navigation-events";

import type { Problems } from "../people/form-parts";
import { useSettledPress } from "../safety/settled-press";
import { useAnswerGuard } from "../setup/setup-api";
import { isSame, keepWords, keptWords, wordsIn, writeWords, type Words } from "./club/kept-words";
import { useUnsavedWords } from "./club/use-unsaved-words";
import { NOT_KNOWN, type Refused, type ResultOf } from "./clubs-api";
import { ClubsProblem, needsAccount } from "./clubs-reader";
import { answerOnItsWay, useClubsCommand, type FormChange } from "./use-clubs-command";

/** Why it can't be saved any more, and whether there is a newer version to open instead. */
export type Stop = { words: string; hasNewer: boolean };
/** What the page around a form gives it. */
export type FormFrame<C extends FormChange> = {
  /** `isHere` says whether the person is still at the form, once whatever comes first is done. */ onSaved: (saved: ResultOf<C>, isHere: () => boolean) => void; /** Where Cancel goes. */ backTo: string;
  /** Reads what is changed again, after anything but a yes. */ onRead?: () => void; stop?: Stop | null; onNewest?: () => void;
};
type Props<W extends Words, C extends FormChange> = FormFrame<C> & {
  accountId: string; /** Which form it is, and of what: where its words are kept. */ slot: string; /** What is stored, as the form shows it. Its names are those of the fields. */ stored: W;
  /** The version of what is changed, or null for a new one. */ version: number | null; /** What it is, in a word. */ noun: string; /** The button that saves a new one. */ start: string;
  /** What the fields say, or null when something in them can't be saved. Then `problems` says what. */ read: (words: W) => C | null;
  problems: Problems; /** The fields whose problem is read out here. */ spoken: readonly string[];
  /** For a form with photos, which aren't kept: whether they are others than when it was opened. */ hasOtherPhotos?: () => boolean;
  children: (locked: boolean) => ReactNode;
};

/** A form that is saved once, however often it is sent. The fields keep their own values, and the form reads them when it is sent. */
export function SentForm<W extends Words, C extends FormChange>({
  accountId, slot, stored, version, noun, start, read, problems, spoken, hasOtherPhotos, stop = null, onRead, onNewest, onSaved, backTo, children,
}: Props<W, C>) {
  const names = Object.keys(stored), typed = () => wordsIn<W>(form.current!, names), keptNow = () => keptWords<W, C>(accountId, slot, names), isNew = version === null;
  const { send, busy: sending, problem: refused } = useClubsCommand(accountId, { reread: onRead });
  const [kept, setKept] = useState(keptNow);
  // The first of these words may be from an older version, however often the form was opened since.
  const typedOn = kept?.version ?? version;
  // What was sent and has no clear answer yet, here or in a form before this one. The same again does it once, but other
  // words, or the same without its photos, could make a second one.
  const [sent, setSent] = useState<C | null>(kept?.sent ?? null);
  // The form that sent it has gone, and this one waits for the answer.
  const [onItsWay, setOnItsWay] = useState(() => (sent ? answerOnItsWay(accountId, sent) : null)), busy = sending !== null || onItsWay !== null;
  // Saved, or left on purpose. The next page is on its way, and a press now would do it again.
  const [over, setOver] = useState<"saved" | "left" | null>(null);
  const form = useRef<HTMLFormElement>(null), submit = useRef<HTMLButtonElement>(null), hasLeft = useRef(false), wasAsking = useRef(false);
  const router = useRouter(), answerGuard = useAnswerGuard();
  const unsure = sent !== null && !busy, locked = busy || unsure || over !== null;
  // Something about their account may have to be put right before anybody can tell.
  const problem: Refused | null = !unsure ? refused : refused && needsAccount(refused) ? { ...NOT_KNOWN, code: refused.code } : NOT_KNOWN;
  // While nobody knows, sending it again still tells, so nothing else is said until then.
  const stopped = !busy && !unsure && over === null ? stop : null;
  const isDirty = () => form.current !== null && (sent !== null || !isSame(typed(), stored) || hasOtherPhotos?.() === true);
  // Out of sight nobody can answer a question, and the words are kept.
  const { leaving, stay } = useUnsavedWords(() => over === null && !hasLeft.current && !form.current?.closest("[hidden]") && isDirty(), (asked) => { if (asked || over === "saved") hasLeft.current = true; });
  const settledPress = useSettledPress(JSON.stringify([leaving?.time, busy, unsure, over, problem?.words, stopped]));
  useLayoutEffect(() => { if (kept && form.current) writeWords(form.current, kept.words); }, [kept]);
  useEffect(() => { form.current?.querySelector<HTMLElement>('[aria-invalid="true"]')?.focus(); }, [problems]);
  const isAsking = leaving !== null && over === null;
  // The question had the focus. The button is switched off while it is being saved.
  useEffect(() => {
    if (wasAsking.current && !isAsking && over !== "left") (submit.current?.disabled ? form : submit).current?.focus({ preventScroll: submit.current?.disabled });
    wasAsking.current = isAsking;
  }, [isAsking, over]);

  const drop = () => { keepWords(accountId, slot, null); setKept(null); };
  function keep() {
    const words = typed();
    keepWords(accountId, slot, isSame(words, stored) ? null : { version: typedOn, words });
  }
  /** Something else on the page may hold unsaved words too, such as a question to Ask, and stop it. */
  const mayGo = (to: string) => {
    hasLeft.current = true;
    hasLeft.current = requestWorkspaceNavigation(to);
    return hasLeft.current;
  };
  function cancel() {
    if (!mayGo(backTo)) return;
    drop();
    setOver("left");
    // The next page says "Loading…" first, and is so short then that the browser would stay at the end of it.
    window.scrollTo(0, 0);
    router.replace(backTo);
  }
  // What the person is sent elsewhere for, or nobody knows yet, is there when they come back.
  const leaves = busy ? "busy" : unsure ? "unsure" : problem && needsAccount(problem) ? "account" : "typed";
  function leave(to: string) {
    if (!mayGo(to)) return;
    if (leaves === "typed") drop();
    setOver("left");
    router.push(to);
  }

  function save(event: FormEvent) {
    event.preventDefault();
    if (!isNew && !isDirty()) return cancel();
    const command = sent ?? read(typed());
    if (command) void post(command);
  }

  async function post(command: C) {
    const isSamePage = answerGuard();
    // This form may be gone before the answer comes, and the next one has to know.
    if (sent === null) keepWords(accountId, slot, { version: typedOn, words: typed(), sent: command });
    setSent(command);
    setOnItsWay(null);
    const answer = await send(command, { isAgain: sent !== null, onItsWay });
    if (!answer || (!answer.ok && answer.unclear)) return;
    // The words may be others by now, typed in another form.
    const now = keptNow();
    if (now && JSON.stringify(now.sent) === JSON.stringify(command)) keepWords(accountId, slot, answer.ok ? null : { ...now, sent: undefined });
    setSent(null);
    if (!answer.ok) return;
    setKept(null);
    setOver("saved");
    onSaved(answer.value, () => isSamePage() && !hasLeft.current);
  }

  const goOn = useEffectEvent(() => { if (sent && onItsWay) void post(sent); });
  useEffect(() => {
    let left = false;
    queueMicrotask(() => { if (!left) goOn(); });
    return () => { left = true; };
  }, []);

  const wrongWords = spoken.map((name) => problems[name]).filter(Boolean).join(" ");
  return (
    <form ref={form} tabIndex={-1} onSubmit={save} onInput={keep} onClickCapture={settledPress} noValidate className="grid gap-lg focus-ring">
      {kept ? (
        <div className="grid justify-items-start gap-sm text-control">
          <p>
            {sent !== null && kept.sent ? `You sent this before.${"photos" in kept.sent && kept.sent.photos?.photos.length ? " Its photos go with it, though this page doesn’t show them now." : ""}`
              : `You typed these words before.${hasOtherPhotos ? " Photos aren’t kept, so check them too." : ""}${kept.version === version ? "" : ` The ${noun} changed since then, so check everything before you save.`}`}
          </p>
          <PressButton disabled={locked} onClick={() => { drop(); writeWords(form.current!, stored); form.current?.querySelector("input")?.focus(); }}>{isNew ? "Start with an empty form" : "Show what is saved"}</PressButton>
        </div>
      ) : null}
      {children(locked)}
      {stopped ? (
        <div className="grid justify-items-start gap-sm">
          <ClubsProblem problem={{ code: "CLUBS_STALE", words: stopped.words }} />
          {stopped.hasNewer ? <PressButton onClick={() => { drop(); onNewest?.(); }}>Open the newest version</PressButton> : null}
        </div>
      ) : problem ? <ClubsProblem problem={problem} /> : null}
      {/* The wrong field may have the focus already, and then nobody would hear what is wrong with it. */}
      {wrongWords ? <p role="alert" className="sr-only">{wrongWords}</p> : null}
      {!isAsking ? (
        <div className="flex flex-wrap gap-xs">
          <PressButton ref={submit} type="submit" tone="primary" size="lg" busy={busy || over === "saved"} disabled={over !== null || stopped !== null}>{busy || over === "saved" ? "Saving…" : unsure ? "Send it again" : isNew ? start : "Save"}</PressButton>
          <PressButton size="lg" disabled={busy || over !== null} onClick={cancel}>Cancel</PressButton>
        </div>
      ) : <LeaveQuestion key={leaving.time} state={leaves} hasPhotos={hasOtherPhotos !== undefined} above={(stopped ?? problem)?.words} onStay={stay} onLeave={() => leave(leaving.to)} />}
    </form>
  );
}

const LEAVE_WORDS = {
  busy: { ask: "This is still being saved. If you leave now, you won’t see how it ends.", yes: "Leave anyway" },
  unsure: { ask: "We don’t know if this was saved. Stay and send it again to find out.", yes: "Leave anyway" },
  account: { ask: "This isn’t saved yet. The words you typed are still here when you come back.", yes: "Leave for now" },
  typed: { ask: "What you typed isn’t saved. It goes if you leave this page.", yes: "Leave without saving" },
};

function LeaveQuestion({ state, hasPhotos, above, onStay, onLeave }: {
  state: keyof typeof LEAVE_WORDS; hasPhotos: boolean; /** What the notice above it says. */ above: string | undefined; onStay: () => void; onLeave: () => void;
}) {
  const box = useRef<HTMLDivElement>(null), question = useRef<HTMLParagraphElement>(null);
  useEffect(() => { question.current?.focus(); }, []);
  // The whole of it, or a small phone would hide an answer behind the tab bar. Other words here or above it move it again.
  useEffect(() => { box.current?.scrollIntoView?.({ block: "nearest" }); }, [state, above]);
  return (
    <div ref={box} role="group" aria-label="Leave this page?" className="grid gap-sm rounded-card border border-rule bg-surface p-md">
      <p ref={question} tabIndex={-1} className="text-control focus-ring">{LEAVE_WORDS[state].ask}{state === "account" && hasPhotos ? " Photos aren’t." : ""}</p>
      <div className="flex flex-wrap gap-xs">
        <PressButton onClick={onStay}>Stay here</PressButton>
        <PressButton tone="danger" onClick={onLeave}>{LEAVE_WORDS[state].yes}</PressButton>
      </div>
    </div>
  );
}
