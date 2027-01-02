"use client";

import { useEffect, useLayoutEffect, useRef, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { z } from "zod";

import { PressButton, SECONDARY_LINK } from "@/components/terroir-ui/press-button";
import { SelectField } from "@/components/terroir-ui/select-field";
import { EVENT_WINES_MAX, type EventsCommand, type Pour } from "@/domains/pilot/clubs/port";
import { wineWords } from "@/domains/pilot/wines/port";
import { guarded } from "@/lib/pilot/guarded-link";
import { requestWorkspaceNavigation } from "@/lib/pilot/navigation-events";

import { WineChoice, type ChosenWine } from "../../inbox/wine-choice";
import { focusIsFree } from "../../safety/free-focus";
import { useSettledPress } from "../../safety/settled-press";
import { CARD, INPUT, readDraft, saveDraft, useAnswerGuard, useLeaveGuardWithWords } from "../../setup/setup-api";
import { NOT_KNOWN, type Read, type Refused } from "../clubs-api";
import { ClubsProblem, needsAccount } from "../clubs-reader";
import type { FormFrame } from "../sent-form";
import { useClubsCommand, type EventChange } from "../use-clubs-command";

const CHOICE = { list: "Wines that can go on the list", then: "Then you can put it on the list here." };
const nameOf = ({ wine }: Pour) => (wine ? wineWords(wine) : "A wine whose page was taken down");
type Put = Extract<EventsCommand, { kind: "save_wines" }>["wines"][number];
/** One wine of the list: one that is stored, or one to add. */
type Row = { key: string; name: string; isCovered: boolean; put: Put };
const rowOf = (pour: Pour): Row => ({ key: pour.pourId, name: nameOf(pour), isCovered: pour.shownAt === null, put: { pourId: pour.pourId } });
/** `to`: what stood on the list when they were added. */
const addedSchema = z.object({ to: z.array(z.string()), wines: z.array(z.object({ name: z.string(), wine: z.object({ wineId: z.string(), editionId: z.string().nullable() }) })) });
/**
 * The wines that somebody added here before. They don't depend on what else is on the list, so they outlast a newer one and a
 * sign-in that ended. Without an answer nobody knows if they were saved, so one that came onto the list since isn't put there twice.
 */
function addedBefore(accountId: string, slot: string, { blind, wines }: Pick<Read<"event">, "blind" | "wines">): Row[] {
  const draft = readDraft(accountId, slot);
  if (draft === null) return [];
  try {
    const kept = addedSchema.parse(JSON.parse(draft)), came = wines.filter(({ pourId }) => !kept.to.includes(pourId));
    return kept.wines.flatMap(({ name, wine }) => {
      const at = came.findIndex((pour) => pour.wine?.wineId === wine.wineId && pour.wine.editionId === wine.editionId);
      if (at >= 0) came.splice(at, 1);
      return at >= 0 ? [] : [{ key: crypto.randomUUID(), name, isCovered: blind, put: { wine } }];
    });
  } catch { return []; }
}
/** What was done to the list last, and where the reader goes on: at the wine that moved, at the words when one went, or where they are. */
type Step = { words: string; to: { key: string } | "words" | null };

/** The wines of a tasting in their order, to add one, to change the order or to take one off. Nothing is saved until the whole list is. */
export function WineList({ of, accountId, stop = null, onRead, onNewest, onSaved, backTo }: FormFrame<EventChange> & {
  /** As it was when this opened. */ of: Read<"event">; accountId: string;
}) {
  const { eventId, eventVersion, blind, wines } = of, slot = `wines:${eventId}`, [stored] = useState(() => wines.map(rowOf)), [before] = useState(() => addedBefore(accountId, slot, of)), [rows, setRows] = useState(() => [...stored, ...before]), [isChoosing, setIsChoosing] = useState(false), [step, setStep] = useState<Step | null>(null), [isSaved, setIsSaved] = useState(false);
  const { send, busy: sending, problem: refused, forget } = useClubsCommand(accountId, { reread: onRead }), busy = sending !== null || isSaved, unsure = refused?.unclear === true, locked = busy || unsure, stopped = locked ? null : stop;
  const problem: Refused | null = refused && unsure ? { ...NOT_KNOWN, code: needsAccount(refused) ? refused.code : NOT_KNOWN.code } : refused;
  const router = useRouter(), answerGuard = useAnswerGuard(), list = useRef<HTMLOListElement>(null), line = useRef<HTMLParagraphElement>(null), opener = useRef<HTMLButtonElement>(null), notice = useRef<HTMLDivElement>(null), isDropped = useRef(false);
  const kept = before.filter((row) => rows.includes(row)).length, isTooLong = rows.length > EVENT_WINES_MAX, isChanged = rows.length !== stored.length || rows.some(({ key }, n) => key !== stored[n].key);
  const held = useLeaveGuardWithWords(!isSaved && (isChanged || busy), sending ? "The list is still being saved. Wait for the answer, then leave."
    : unsure ? "We don’t know if the list was saved. Send it again to find out, or press Cancel, then leave." : "The list isn’t saved yet. Save it, or press Cancel, then leave.", sending ? null : backTo);
  const settledPress = useSettledPress(JSON.stringify([rows.map(({ key }) => key), busy, problem?.words, stopped]));
  const added = isSaved ? [] : rows.flatMap(({ name, put }) => ("wine" in put ? [{ name, wine: put.wine }] : []));
  const draft = added.length > 0 ? JSON.stringify({ to: stored.map(({ key }) => key), wines: added }) : null;
  // The search clears what this tab keeps when somebody signs in, so the wines are written once more as the list goes. If that is somebody else,
  // the account check removes them after it.
  useEffect(() => {
    const keep = () => { if (!isDropped.current) saveDraft(accountId, slot, draft); };
    keep();
    return keep;
  }, [accountId, slot, draft]);
  // The search gives the focus back to the button that opened it, which is off once the list can't be saved any more.
  useEffect(() => { if (!isChoosing && focusIsFree(null, notice.current)) notice.current?.focus(); }, [isChoosing]);
  // A row that moves loses the focus, and one that goes takes it along.
  useLayoutEffect(() => {
    if (!step?.to) return;
    (step.to === "words" ? line.current : list.current?.querySelector<HTMLElement>(`[data-wine="${step.to.key}"] select`))?.focus();
  }, [step]);

  const change = (next: Row[], done: Step) => { isDropped.current = false; setRows(next); setStep(done); forget(); };
  function move(row: Row, to: number) {
    const others = rows.filter((one) => one !== row);
    change([...others.slice(0, to - 1), row, ...others.slice(to - 1)], { words: `\u2068${row.name}\u2069 is number ${to} now.`, to: { key: row.key } });
  }
  // The same wine may be poured twice. An organiser may add a few, so the focus goes back to the button that adds one, as long as there is one.
  function add({ wineId, editionId, words: name }: ChosenWine) {
    setIsChoosing(false);
    change([...rows, { key: crypto.randomUUID(), name, isCovered: blind, put: { wine: { wineId, editionId } } }], { words: `\u2068${name}\u2069 is number ${rows.length + 1}, once you save the list.`, to: rows.length + 1 < EVENT_WINES_MAX ? null : "words" });
  }
  function drop() {
    isDropped.current = true;
    saveDraft(accountId, slot, null);
  }
  async function save() {
    if (!isChanged && !unsure) { if (requestWorkspaceNavigation(backTo)) router.replace(backTo); return; }
    const isHere = answerGuard(), command: Extract<EventsCommand, { kind: "save_wines" }> = { kind: "save_wines", eventId, expectedVersion: eventVersion, wines: rows.map(({ put }) => put) };
    const sent = await send(command, { isAgain: unsure });
    if (!sent?.ok) return;
    if (isHere()) drop();
    setIsSaved(true);
    onSaved(sent.value, isHere);
  }

  return (
    <div onClickCapture={settledPress} className="grid gap-lg">
      <section className={CARD}>
        <h2 tabIndex={-1} className="font-serif text-subheading focus-ring">In the order you pour them</h2>
        {/* A wine that moved or came can be seen. Only one that went needs words on the page. */}
        <p ref={line} role="status" tabIndex={-1} className={step?.to === "words" ? "mt-sm text-control font-medium focus-ring" : "sr-only"}>{step?.words ?? ""}</p>
        {kept > 0 ? <p className="mt-sm text-control text-ink-soft">{kept === 1 ? "A wine that you added before is on this list. It isn’t saved yet." : `${kept} wines that you added before are on this list. They aren’t saved yet.`}</p> : null}
        {rows.length === 0 ? <p className="mt-sm text-control text-ink-soft">No wines are on the list.</p> : (
          <ol ref={list} className="mt-sm">
            {rows.map((row, index) => {
              const { key, name, isCovered } = row;
              return (
                <li key={key} data-wine={key} className="flex items-start gap-sm border-t border-rule py-sm text-control first:border-t-0">
                  <div className="w-20 shrink-0">
                    <SelectField aria-label={`Place of ${name}`} value={index + 1} disabled={locked} onChange={(event) => move(row, Number(event.target.value))} className={INPUT}>
                      {rows.map((one, n) => <option key={one.key} value={n + 1}>{n + 1}</option>)}
                    </SelectField>
                  </div>
                  <div className="grid min-w-0 flex-1 justify-items-start gap-xs pt-sm">
                    <p className="font-medium wrap-anywhere"><bdi>{name}</bdi>{isCovered ? <span className="block font-normal text-ink-soft">Covered</span> : null}</p>
                    <PressButton size="sm" disabled={locked} aria-label={`Take off: ${name}`} onClick={() => change(rows.filter((one) => one !== row), { words: `\u2068${name}\u2069 is off the list, once you save it.`, to: "words" })}>Take off</PressButton>
                  </div>
                </li>
              );
            })}
          </ol>
        )}
        <div className="mt-md">
          {rows.length < EVENT_WINES_MAX ? <PressButton ref={opener} disabled={locked || stop !== null} onClick={() => setIsChoosing(true)}>Add a wine</PressButton>
            : <p className="text-control text-ink-soft">{isTooLong ? `A list has room for ${EVENT_WINES_MAX} wines. Take ${rows.length - EVENT_WINES_MAX} off before you save.` : `The list is full: ${EVENT_WINES_MAX} wines.`}</p>}
        </div>
      </section>
      {isChoosing ? <WineChoice words={isChanged ? { ...CHOICE, leaving: "Save this list before you go, or it stays as it was." } : CHOICE} opener={opener} onClose={() => setIsChoosing(false)} onChoose={add} /> : null}
      {held}
      {stopped ? (
        <div ref={notice} tabIndex={-1} className="grid justify-items-start gap-sm focus-ring">
          <ClubsProblem problem={{ code: "EVENTS_STALE", words: `${stopped.words}${stopped.hasNewer && added.length > 0 ? " Open the newest list: what you added stands at the end of it." : ""}` }} />
          {stopped.hasNewer ? <PressButton onClick={onNewest}>Open the newest list</PressButton> : null}
        </div>
      ) : problem ? <ClubsProblem problem={problem.code === "EVENTS_WINE_NOT_FOUND" ? { ...problem, words: `${problem.words} Take off the wines you added last, then choose them again.` } : problem} /> : null}
      <div className="flex flex-wrap gap-xs">
        <PressButton tone="primary" busy={busy} disabled={busy || stopped !== null || isTooLong} onClick={() => void save()}>{busy ? "Saving…" : unsure ? "Send it again" : "Save the list"}</PressButton>
        <Link href={backTo} replace onClick={(event) => guarded(backTo, { onAllowed: drop })(event)} className={SECONDARY_LINK}>Cancel</Link>
      </div>
    </div>
  );
}
