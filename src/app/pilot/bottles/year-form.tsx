"use client";

import { useRef, useState } from "react";

import type { BottleCommand, OwnBottle } from "@/domains/pilot/bottles/port";

import { Choice, Labelled } from "./claim-form";
import { CommandForm } from "./command-form";
import { correctedWords } from "./history-words";
import { savedWords, type useBottleCommand } from "./use-bottle-command";
import { checkYear, NEWER } from "./year-check";

export const YEAR_DOUBT = "We don’t know if the vintage was corrected. Look at it once this page has loaded again.";
export const YEAR_REFUSED = "Your earlier correction of the vintage wasn’t saved.";
const KINDS = [["year", "A year"], ["non_vintage", "No year (NV)"], ["unknown", "Not known"]] as const;

export type YearCommand = Extract<BottleCommand, { kind: "correct_year" }>;

/** Another vintage for the wine of this bottle, and so for every bottle that was added as this wine. The form says so before it is sent. */
export function YearForm({ bottle, sameWine, command, onSaved, ...ends }: {
  /** As the page has it now. */ bottle: OwnBottle; sameWine: number; command: ReturnType<typeof useBottleCommand>;
  /** With the words that say it, and what was saved when this is news: the answer to an older try can be older than the page. */ onSaved: (words: string, entryId: string, news: YearCommand | null) => void; onRefused: () => void; onClose: () => void;
}) {
  const { vintageKind, vintageYear } = bottle.wine;
  const [kind, setKind] = useState<string>(vintageKind === "unknown" ? "" : vintageKind);
  /** The vintage that the person saw when they began, or when they were told that it changed. */
  const seen = useRef(bottle.wine);
  const bottles = sameWine === 1 ? "This is the only bottle that you added as this wine." : `This goes for all ${sameWine} bottles that you added as this wine, also those that are finished or gone.`;
  return (
    <CommandForm
      title="Correct the vintage" note={`${bottles} What it says now stays in the history.`} saves="Save" doubt={YEAR_DOUBT} command={command} {...ends}
      check={(form, isTold) => {
        if (isTold) seen.current = bottle.wine;
        const checked = checkYear(form, bottle.bottleId, seen.current, bottle.wine);
        // This tells them too, so the next try is about the newer one.
        if ("problems" in checked && Object.values(checked.problems).includes(NEWER)) seen.current = bottle.wine;
        return checked;
      }}
      onDone={(receipt) => {
        const { command: sent, bottles: count = 1, entryId, replayed } = receipt;
        if (sent.kind !== "correct_year") return;
        const words = savedWords(receipt, `Vintage corrected: ${correctedWords(sent)}${count === 1 ? "" : `, for ${count} bottles`}.`);
        onSaved(words, entryId, replayed ? null : sent);
      }}
    >
      {({ field, wrong }) => (
        <>
          <Labelled label="The vintage" problem={wrong("vintageKind")}><Choice {...field("vintageKind")} choices={KINDS} chosen={kind} onChange={(event) => setKind(event.target.value)} /></Labelled>
          {kind === "year" ? <Labelled label="Year" problem={wrong("vintageYear")}><input {...field("vintageYear")} inputMode="numeric" maxLength={4} autoComplete="off" defaultValue={vintageYear ?? ""} /></Labelled> : null}
        </>
      )}
    </CommandForm>
  );
}
