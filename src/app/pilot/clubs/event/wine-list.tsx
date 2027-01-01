"use client";

import { useLayoutEffect, useRef, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";

import { PressButton, SECONDARY_LINK } from "@/components/terroir-ui/press-button";
import { SelectField } from "@/components/terroir-ui/select-field";
import type { EventsCommand, Pour } from "@/domains/pilot/clubs/port";
import { wineWords } from "@/domains/pilot/wines/port";
import { guarded } from "@/lib/pilot/guarded-link";
import { requestWorkspaceNavigation } from "@/lib/pilot/navigation-events";

import { useSettledPress } from "../../safety/settled-press";
import { CARD, INPUT, useAnswerGuard, useLeaveGuardWithWords } from "../../setup/setup-api";
import type { Read } from "../clubs-api";
import { ClubsProblem } from "../clubs-reader";
import type { FormFrame } from "../sent-form";
import { useClubsCommand, type EventChange } from "../use-clubs-command";

const nameOf = ({ wine }: Pour) => (wine ? wineWords(wine) : "A wine whose page was taken down");
/** What was done to the list last. `pourId`: the wine that moved, where the reader goes on. Null when it is off the list. */
type Step = { words: string; pourId: string | null };

/** The wines of a tasting in their order, to change it or to take one off. Nothing is saved until the whole list is. */
export function WineList({ of: { eventId, eventVersion, wines }, accountId, stop = null, onRead, onNewest, onSaved, backTo }: FormFrame<EventChange> & {
  /** As it was when this opened. */ of: Read<"event">; accountId: string;
}) {
  const [pours, setPours] = useState(wines), [step, setStep] = useState<Step | null>(null), [isSaved, setIsSaved] = useState(false);
  const { send, busy: sending, problem, forget } = useClubsCommand(accountId, { reread: onRead }), busy = sending !== null || isSaved, unsure = problem?.code === "unknown", locked = busy || unsure;
  const router = useRouter(), answerGuard = useAnswerGuard(), list = useRef<HTMLOListElement>(null), line = useRef<HTMLParagraphElement>(null);
  const isChanged = pours.length !== wines.length || pours.some(({ pourId }, n) => pourId !== wines[n].pourId);
  const held = useLeaveGuardWithWords(!isSaved && (isChanged || busy), sending ? "The list is still being saved. Wait for the answer, then leave."
    : unsure ? "We don’t know if the list was saved. Send it again to find out, or press Cancel, then leave." : "The list isn’t saved yet. Save it, or press Cancel, then leave.", sending ? null : backTo);
  const settledPress = useSettledPress(JSON.stringify([pours.map(({ pourId }) => pourId), busy, problem?.words, stop]));
  // A row that moves loses the focus, and one that goes takes it along.
  useLayoutEffect(() => {
    if (!step) return;
    (step.pourId === null ? line.current : list.current?.querySelector<HTMLElement>(`[data-pour="${step.pourId}"] select`))?.focus();
  }, [step]);

  const change = (next: readonly Pour[], done: Step) => { setPours([...next]); setStep(done); forget(); };
  function move(pour: Pour, to: number) {
    const others = pours.filter((one) => one !== pour);
    change([...others.slice(0, to - 1), pour, ...others.slice(to - 1)], { words: `\u2068${nameOf(pour)}\u2069 is number ${to} now.`, pourId: pour.pourId });
  }
  async function save() {
    if (!isChanged && !unsure) { if (requestWorkspaceNavigation(backTo)) router.replace(backTo); return; }
    const isHere = answerGuard(), command: Extract<EventsCommand, { kind: "save_wines" }> = { kind: "save_wines", eventId, expectedVersion: eventVersion, wines: pours.map(({ pourId }) => ({ pourId })) };
    const sent = await send(command, { isAgain: unsure });
    if (!sent?.ok) return;
    setIsSaved(true);
    onSaved(sent.value, isHere);
  }

  return (
    <div onClickCapture={settledPress} className="grid gap-lg">
      <section className={CARD}>
        <h2 tabIndex={-1} className="font-serif text-subheading focus-ring">In the order you pour them</h2>
        {/* A wine that moved can be seen. Only one that went needs words on the page. */}
        <p ref={line} role="status" tabIndex={-1} className={step?.pourId === null ? "mt-sm text-control font-medium focus-ring" : "sr-only"}>{step?.words ?? ""}</p>
        {pours.length === 0 ? <p className="mt-sm text-control text-ink-soft">No wines are on the list.</p> : (
          <ol ref={list} className="mt-sm">
            {pours.map((pour, index) => {
              const name = nameOf(pour);
              return (
                <li key={pour.pourId} data-pour={pour.pourId} className="flex items-start gap-sm border-t border-rule py-sm text-control first:border-t-0">
                  <div className="w-20 shrink-0">
                    <SelectField aria-label={`Place of ${name}`} value={index + 1} disabled={locked} onChange={(event) => move(pour, Number(event.target.value))} className={INPUT}>
                      {pours.map(({ pourId }, n) => <option key={pourId} value={n + 1}>{n + 1}</option>)}
                    </SelectField>
                  </div>
                  <div className="grid min-w-0 flex-1 justify-items-start gap-xs pt-sm">
                    <p className="font-medium wrap-anywhere"><bdi>{name}</bdi>{pour.shownAt === null ? <span className="block font-normal text-ink-soft">Covered</span> : null}</p>
                    <PressButton size="sm" disabled={locked} aria-label={`Take off: ${name}`} onClick={() => change(pours.filter((one) => one !== pour), { words: `\u2068${name}\u2069 is off the list, once you save it.`, pourId: null })}>Take off</PressButton>
                  </div>
                </li>
              );
            })}
          </ol>
        )}
      </section>
      {held}
      {stop && !unsure ? (
        <div className="grid justify-items-start gap-sm">
          <ClubsProblem problem={{ code: "EVENTS_STALE", words: stop.words }} />
          {stop.hasNewer ? <PressButton onClick={onNewest}>Open the newest list</PressButton> : null}
        </div>
      ) : problem ? <ClubsProblem problem={problem} /> : null}
      <div className="flex flex-wrap gap-xs">
        <PressButton tone="primary" busy={busy} disabled={busy || (stop !== null && !unsure)} onClick={() => void save()}>{busy ? "Saving…" : unsure ? "Send it again" : "Save the list"}</PressButton>
        <Link href={backTo} replace onClick={guarded(backTo)} className={SECONDARY_LINK}>Cancel</Link>
      </div>
    </div>
  );
}
