"use client";

import { useRef } from "react";

import { OUT_REASONS, type OwnBottle } from "@/domains/pilot/bottles/port";

import { Choice, Labelled } from "./claim-form";
import { CommandForm } from "./command-form";
import { checkOut, whyItStays } from "./out-check";
import { savedWords, type useBottleCommand } from "./use-bottle-command";

export const OUT_DOUBT = "We don’t know if it was taken out. Look at the bottle and its history once they have loaded.";
export const OUT_REFUSED = "Your earlier request to take it out wasn’t saved.";

/** A sealed bottle leaves the collection, with why. It asks for no price and no name. */
export function OutForm({ bottle, command, onSaved, ...ends }: {
  /** As the page has it now. */ bottle: OwnBottle; command: ReturnType<typeof useBottleCommand>;
  /** With the words that say it. */ onSaved: (words: string, entryId: string) => void; onRefused: () => void; onClose: () => void;
}) {
  /** The bottle as the person saw it when they began, or when they were told that it changed. */
  const seen = useRef(bottle);
  const { slot } = bottle;
  return (
    <CommandForm
      title="Take it out of your collection" saves="Take it out" doubt={OUT_DOUBT} command={command} over={whyItStays(bottle)} {...ends}
      note={`${slot ? `It leaves its slot: ${slot.unitName}, ${slot.slotName}. ` : ""}It is recorded with the time now, and its history stays. If it was a mistake, you can put it back from this page.${slot ? " Its slot isn’t kept for it." : ""}`}
      check={(form, isTold) => {
        if (isTold) seen.current = bottle;
        return checkOut(form, seen.current);
      }}
      onDone={(receipt) => onSaved(savedWords(receipt, "Taken out of your collection."), receipt.entryId)}
    >
      {({ field, wrong }) => (
        <>
          <Labelled label="Why it leaves" problem={wrong("reason")}><Choice {...field("reason")} choices={Object.entries(OUT_REASONS)} /></Labelled>
          <Labelled label="Your note, if you like. Needed for “Another reason”." problem={wrong("note")}><textarea {...field("note")} rows={3} /></Labelled>
        </>
      )}
    </CommandForm>
  );
}
