"use client";

import Link from "next/link";

import { SECONDARY_LINK } from "@/components/terroir-ui/press-button";
import { guarded } from "@/lib/pilot/guarded-link";

import { CARD } from "../../setup/setup-api";
import { AskFirst } from "../ask-first";
import type { Read } from "../clubs-api";
import { ClubsProblem } from "../clubs-reader";
import { eventHref } from "../events-words";
import type { ClubsSender } from "../use-clubs-command";

/** What an organiser can do with the tasting itself. */
export function RunTasting({ event: { eventId, me, wines }, isStarted, sender, onAsk, onDone }: { event: Read<"event">; /** By the clock of this device. */ isStarted: boolean; sender: ClubsSender; /** Reads the tasting again. */ onAsk: () => void; onDone: (words: string) => void }) {
  const can = me?.can ?? [], edit = eventHref(eventId, "edit");
  // Nobody could show them later.
  const shows = isStarted && wines.some(({ shownAt }) => shownAt === null);
  if (!can.includes("edit") && !can.includes("cancel") && !sender.problem) return null;
  return (
    <section tabIndex={-1} className={`${CARD} grid gap-md text-control focus-ring`} aria-label="Run this tasting">
      <p className="font-semibold">You run this tasting</p>
      {sender.problem ? <ClubsProblem problem={sender.problem} /> : null}
      <div className="flex flex-wrap gap-xs">
        {can.includes("edit") ? <Link href={edit} onClick={guarded(edit)} className={SECONDARY_LINK}>Change the tasting</Link> : null}
        {can.includes("cancel") ? (
          <AskFirst sender={sender} command={{ kind: "cancel_event", eventId }} press="Cancel the tasting" about={`Cancel this tasting? It can’t be undone. Everyone who is coming or waits gets a notice.${shows ? " Its covered wines are shown then to everyone who can see the tasting." : ""}`}
            yes="Cancel it" no="Keep it" working="Cancelling…" onAsk={onAsk} onDone={() => onDone("The tasting is cancelled.")} />
        ) : null}
      </div>
    </section>
  );
}
