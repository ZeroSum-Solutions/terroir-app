"use client";

import { useEffect, useId, useRef, useState, type FormEvent, type ReactNode, type Ref } from "react";
import { flushSync } from "react-dom";

import { PressButton } from "@/components/terroir-ui/press-button";
import { BOTTLES_REFUSALS, OUT_REASONS, WASTE_REASONS, type BottleReceipt, type OwnBottle, type StockCommand, type YearCommand } from "@/domains/pilot/bottles/port";

import { CARD, INPUT, useLeaveGuardWithWords } from "../setup/setup-api";
import { Choice, Labelled, leaveWords, RISK } from "./form-parts";
import { correctedWords } from "./history-words";
import { checkStock, STOCK_FIELDS, stockActions, type StockAction, type StockField, type StockProblems } from "./stock-check";
import { savedWords, type useBottleCommand } from "./use-bottle-command";

/** What the person is recording, and the bottle as they saw it when they began. */
export type StockAsked = { action: StockAction; bottle: OwnBottle };
const NAMES: Record<StockAction, string> = { open: "Open it", draw: "Pour or throw away", finish: "Finish it", out: "Take it out", year: "Correct the vintage" };
const DONE: Record<StockAction, string> = { open: "Opened.", draw: "The amount was recorded.", finish: "Finished.", out: "Taken out of your collection.", year: "The vintage was corrected." };
const FATES = [["pour", "It was poured"], ["waste", "It was thrown away"]] as const;
const KEPT_WITH = [["none", "Nothing"], ["vacuum", "A vacuum stopper"], ["argon", "Argon"], ["coravin", "Coravin"]] as const;

const SERVICE_OFF = BOTTLES_REFUSALS.BOTTLES_SERVICE_OFF.message;
const DOUBT = "We don’t know if that was saved. Look at the bottle and its history once they have loaded, before you record it again.";
const REFUSED = "What you recorded of the bottle earlier wasn’t saved.";
const ON_ITS_WAY = "What you recorded earlier is still being sent. You can go on once its answer is here.";
const PART = "Only a part of finishing the bottle was saved. Look at the bottle and its history before you go on.";

type Command = ReturnType<typeof useBottleCommand>;
type Ends = {
  /** With the words that say it, and the last receipt. */ onDone: (words: string, receipt: BottleReceipt) => void; onClose: () => void;
  /** The bottle isn't as it is on screen. `isOver`: it was refused, and the form has nothing more to send. `isLater`: after a part of it was saved. */ onRefused: (isOver: boolean, isLater: boolean) => void;
};

/** What can be done with the bottle now. Each stock command takes the bottle as the person saw it, so one that changed meanwhile is refused, never changed twice. */
export function StockPanel({ bottle, sameWine, asked, isPart, isTold, isBehind, isRead, hasMore, staying, command, first, onAsk, ...ends }: Ends & {
  /** As the page has it now. */ bottle: OwnBottle; /** How many bottles were added as this wine. */ sameWine: number; asked: StockAsked | null; /** What was refused was the rest of something. */ isPart: boolean;
  /** The page says already that the right to it is gone. */ isTold: boolean;
  /** The ledger has a newer state than the page, so nothing can be done with this one. */ isBehind: boolean;
  /** The page has read the bottle and its lines, and isn't reading them again. */ isRead: boolean; /** There are later lines that it hasn't read. */ hasMore: boolean;
  /** Why the page is held, when the person tried to leave it. */ staying: ReactNode;
  command: Command; /** The first button. */ first: Ref<HTMLButtonElement>; onAsk: (asked: StockAsked) => void;
}) {
  const { problem, missed } = command;
  const reason = useRef<HTMLParagraphElement>(null);
  // One that comes after its form was cleared says what it was about: something else can have been saved since.
  const words = missed ? (isPart ? PART : `${REFUSED} ${missed.words}`) : asked !== null || problem === null ? null : problem.code === "unknown" ? DOUBT : isPart ? PART : problem.words;
  // The form is gone, and what had the focus with it.
  useEffect(() => {
    if (words === null || document.activeElement !== document.body) return;
    reason.current?.focus({ preventScroll: true });
    reason.current?.scrollIntoView?.({ block: "center" });
  }, [words]);
  const actions = stockActions(bottle);
  const row = useRef<HTMLDivElement>(null);
  const canGoOn = isRead && !hasMore;
  function goOn() {
    if (!canGoOn) return reason.current?.focus({ preventScroll: true });
    flushSync(command.seen);
    (row.current?.querySelector<HTMLElement>("button") ?? reason.current)?.focus({ preventScroll: true });
  }
  return (
    <div className="mt-md grid justify-items-start gap-sm empty:hidden">
      {words === null ? null : <p ref={reason} tabIndex={-1} role="alert" className={`${RISK} focus-ring`}>{words}</p>}
      {asked !== null ? <StockForm key={asked.action} {...asked} {...ends} sameWine={sameWine} command={command} />
        // Its form was cleared. A new one would have another key, so the same pour could be written twice.
        : command.busy ? <><p role="status" className="text-control">{ON_ITS_WAY}</p>{staying}</>
        : command.isUnseen ? (
          <>
            {isRead && hasMore ? <p className="text-control">What you recorded can be further down. Show all the later lines first.</p> : null}
            {/* It stays while the page is read again, so it keeps the focus. */}
            <PressButton aria-disabled={!canGoOn || undefined} className="aria-disabled:cursor-not-allowed aria-disabled:text-ink-disabled" onClick={goOn}>I have looked</PressButton>
          </>
        )
        : isBehind ? null : (
          <div ref={row} className="flex flex-wrap gap-sm">
            {actions.map((action, index) => <PressButton key={action} data-action={action} ref={index === 0 ? first : undefined} tone={index === 0 && action !== "out" && action !== "year" ? "primary" : "secondary"} onClick={() => onAsk({ action, bottle })}>{NAMES[action]}</PressButton>)}
          </div>
        )}
      {bottle.canService || bottle.gone || bottle.state.status === "closed" || words?.endsWith(SERVICE_OFF) || isTold ? null : <p className="text-control text-ink-soft">{SERVICE_OFF}</p>}
    </div>
  );
}

const TITLES: Record<StockAction, string> = { open: "Open this bottle", draw: "Pour or throw away", finish: "Finish this bottle", out: "Take it out of your collection", year: "Correct the vintage" };
const NOTES: Record<Exclude<StockAction, "year">, string> = {
  open: "It is recorded with the time now. This can’t be undone.",
  draw: "It is recorded with the time now. You can undo it until the bottle is finished, or counted again.",
  finish: "It is recorded with the time now. This can’t be undone, and no earlier pour can be undone after it.",
  out: "It is recorded with the time now, and its history stays. You find it under “Bottles that left” on your collection page, and can put it back from there.",
};
/** A correction goes for the wine, so it reaches further than this bottle. In Market it can close somebody's offer, and nothing brings that back. */
const yearNote = (sameWine: number) => `${sameWine === 1 ? "This is the only bottle that you added as this wine."
  : `This goes for all ${sameWine} bottles that you added as this wine, also those that are finished or have left.`} The history keeps what it was. If you have listed ${
  sameWine === 1 ? "it" : "one of them"} in Market, look at that listing afterwards: it can change too, and offers that wait for your answer are then closed.`;
const KINDS = [["year", "A year"], ["non_vintage", "No vintage (NV)"], ["unknown", "Not known"]] as const;
const doneWords = (action: StockAction, { command, bottles = 1 }: BottleReceipt) => (command.kind === "correct_year"
  ? `Vintage corrected: ${correctedWords(command)}${bottles === 1 ? "" : `, for ${bottles} bottles`}.` : DONE[action]);

function StockForm({ action, bottle, sameWine, command: { send, busy, problem, last }, onDone, onRefused, onClose }: StockAsked & Ends & { sameWine: number; command: Command }) {
  const id = useId();
  const form = useRef<HTMLFormElement>(null), title = useRef<HTMLHeadingElement>(null), save = useRef<HTMLButtonElement>(null);
  const [problems, setProblems] = useState<StockProblems>({});
  const [typed, setTyped] = useState(false);
  const [fate, setFate] = useState("");
  const { vintageKind: before, vintageYear } = bottle.wine;
  const [kind, setKind] = useState<string>(before === "unknown" ? "" : before);
  /** What is still to be sent, and whether some of it was saved. `useBottleCommand` keeps the key of the first one until its receipt comes. */
  const [left, setLeft] = useState<{ commands: (StockCommand | YearCommand)[]; isLater: boolean } | null>(null);
  /** From the first command to the last receipt: it is never free in between. */
  const [isRunning, setRunning] = useState(false);
  /** The same, for a second press that comes before that is drawn. */
  const running = useRef(false);
  /** The form was cleared, or somebody else is here now, or nobody. Asking again who is here doesn’t stop it. */
  const isGone = useRef(false);
  useEffect(() => { isGone.current = false; return () => { isGone.current = true; }; }, []);
  const waits = busy || isRunning, unsure = !waits && problem?.code === "unknown" && left !== null;
  const held = useLeaveGuardWithWords(typed || waits || unsure, leaveWords(waits, unsure));
  useEffect(() => { title.current?.focus(); }, []);
  const isNotSaved = !waits && problem?.code === "not_saved";
  useEffect(() => { if ((unsure || isNotSaved) && document.activeElement === document.body) save.current?.focus(); }, [unsure, isNotSaved]);

  function submit(event: FormEvent) {
    event.preventDefault();
    if (!form.current || waits || running.current) return;
    if (unsure) return void deliver(left);
    const checked = checkStock(action, bottle, new FormData(form.current));
    // Drawn before the focus moves, so the field already names its problem, and drawn anew so it is said each time.
    flushSync(() => setProblems({}));
    if ("commands" in checked) return void deliver({ commands: checked.commands, isLater: false });
    flushSync(() => setProblems(checked.problems));
    form.current.querySelector<HTMLElement>(`[data-field="${STOCK_FIELDS.find((name) => checked.problems[name])}"]`)?.focus();
  }
  /** One after the other, the next only after a receipt, and none once the form is gone. If it stops halfway, the bottle is truly in that state. */
  async function deliver({ commands, isLater }: NonNullable<typeof left>) {
    running.current = true;
    setRunning(true);
    for (const [index, command] of commands.entries()) {
      const rest = { commands: commands.slice(index), isLater: isLater || index > 0 };
      setLeft(rest);
      const receipt = await send(command);
      const isLast = rest.commands.length === 1;
      if (receipt && !isLast && !isGone.current) continue;
      running.current = false;
      setRunning(false);
      if (receipt) onDone(isLast ? savedWords(receipt, doneWords(action, receipt)) : PART, receipt);
      // Nothing at all was saved, so the form can stay as it was typed. After a part of it the bottle is another one.
      else if (last()?.code !== "not_saved" || rest.isLater || isGone.current) onRefused(last()?.code !== "unknown", rest.isLater);
      return;
    }
  }

  const { remainingMl } = bottle.state;
  const field = (name: StockField) => ({
    name, "data-field": name, disabled: waits || unsure, className: INPUT, "aria-invalid": problems[name] ? true : undefined, "aria-describedby": problems[name] ? `${id}-${name}` : undefined,
  });
  // The reason goes with its problem when the wine was poured after all, and the year when there is none.
  const isStopped = STOCK_FIELDS.some((name) => problems[name] && (name !== "reason" || action === "out" || fate === "waste") && (name !== "vintageYear" || kind === "year"));
  const wrong = (name: StockField) => (problems[name] ? <p id={`${id}-${name}`} className={`mt-xs ${RISK}`}>{problems[name]}</p> : null);
  return (
    <form ref={form} noValidate aria-labelledby={`${id}-title`} onSubmit={submit} onChange={() => setTyped(true)} className={`${CARD} grid w-full gap-md`}>
      <h2 id={`${id}-title`} ref={title} tabIndex={-1} className="font-serif text-subheading font-bold focus-ring">{TITLES[action]}</h2>
      {action === "open" ? <Labelled label="Kept fresh with"><Choice name="preservation" disabled={waits || unsure} className={INPUT} choices={KEPT_WITH} chosen="none" none={null} /></Labelled> : null}
      {action === "out" ? (
        <>
          <Labelled label="Why it leaves" problem={wrong("reason")}><Choice {...field("reason")} choices={Object.entries(OUT_REASONS)} /></Labelled>
          <Labelled label="Your note, if you like. Needed for “Another reason”." problem={wrong("note")}><textarea {...field("note")} className={`${INPUT} py-sm`} rows={3} /></Labelled>
        </>
      ) : action === "year" ? (
        <>
          <Labelled label="The vintage" problem={wrong("vintageKind")}><Choice {...field("vintageKind")} choices={KINDS} chosen={kind} onChange={(event) => setKind(event.target.value)} /></Labelled>
          {kind === "year" ? <Labelled label="Year" problem={wrong("vintageYear")}><input {...field("vintageYear")} inputMode="numeric" maxLength={4} autoComplete="off" defaultValue={vintageYear ?? ""} /></Labelled> : null}
        </>
      ) : action !== "open" && remainingMl > 0 ? (
        <>
          <Labelled label={action === "draw" ? "What happened to the wine" : `What happened to the last ${remainingMl} ml`} problem={wrong("fate")}><Choice {...field("fate")} choices={FATES} onChange={(event) => setFate(event.target.value)} /></Labelled>
          {fate === "waste" ? <Labelled label="Why" problem={wrong("reason")}><Choice {...field("reason")} choices={Object.entries(WASTE_REASONS)} /></Labelled> : null}
          {action === "draw" ? <Labelled label={`How much, in ml. ${remainingMl} ml ${remainingMl === 1 ? "was" : "were"} left when you began.`} problem={wrong("amount")}><input {...field("amount")} inputMode="numeric" autoComplete="off" /></Labelled> : null}
        </>
      ) : null}
      <p id={`${id}-says`} className="text-control text-ink-soft">{action === "finish" && bottle.state.status === "sealed" ? "It is recorded as opened, emptied and finished. " : null}{action === "year" ? yearNote(sameWine) : NOTES[action]}{action === "out" && bottle.slot ? ` It leaves its slot (${bottle.slot.unitName}, ${bottle.slot.slotName}), which isn’t kept for it.` : null}</p>
      {/* Without `left` the form was drawn anew after the page couldn't be read. It has the bottle as it was, so the ledger takes no second pour from it. */}
      {unsure || isNotSaved ? <p role="alert" className={RISK}>{problem?.words}</p> : problem?.code === "unknown" && left === null ? <p role="alert" className={RISK}>{DOUBT}</p> : null}
      {isStopped ? <p role="alert" className={RISK}>Nothing was sent. Check the fields marked above.</p> : null}
      {held}
      <div className="flex flex-wrap gap-sm">
        <PressButton ref={save} type="submit" tone="primary" aria-describedby={`${id}-says`} busy={waits}>{unsure ? "Send again" : action === "draw" || action === "year" ? "Save" : NAMES[action]}</PressButton>
        <PressButton disabled={waits} onClick={onClose}>{unsure ? "Close" : "Cancel"}</PressButton>
      </div>
    </form>
  );
}
