"use client";

import { useEffect, useState } from "react";
import { PressButton } from "@/components/terroir-ui/press-button";
import type { CustodyScope } from "@/domains/custody/contract";
import type { LossEntry, Losses, LossTotal } from "@/domains/custody/losses";
import styles from "../pilot-flow.module.css";
import { INPUT } from "../service-bottle-card";
import { MoreSection } from "../service-more";
import { plural, readableTime, timeInSentence, vintageWord } from "../service-words";
import { COMP_WORD, WRITE_OFF_WORD } from "../write-off/write-off-words";
import { lastDays, loadLosses, rangeOf, type LossDays, type LossesLoad } from "./losses-client-api";

const PRESETS = [["Today", 1], ["Last 7 days", 7], ["Last 30 days", 30]] as const;
const FAILURE: Record<Exclude<LossesLoad["kind"], "loaded">, string> = {
  denied: "Your account doesn’t include losses at this venue, so they are hidden.",
  offline: "You’re offline. Reconnect, then load them again.",
  failed: "Losses couldn’t load right now. This doesn’t mean there were none. Try again.",
};
const ml = (value: number) => `${value.toLocaleString("en-US")} ml`;
const dayWords = (day: string) => { const [y, m, d] = day.split("-").map(Number); return new Date(y, m - 1, d).toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric" }); };
const daysWords = ({ first, last }: LossDays) => first === last ? dayWords(first) : `${dayWords(first)} to ${dayWords(last)}`;
function reasonWord(row: LossTotal | LossEntry): string {
  return row.kind === "waste" ? "Waste from open bottles" : row.kind === "comp" ? COMP_WORD[row.reason] : WRITE_OFF_WORD[row.reason];
}

/** Read only: what was lost and what was given away in a period. Nothing is asked for until dates are chosen. */
export function LossesPanel({ actorUserId, scope }: { actorUserId: string; scope: CustodyScope }) {
  const { actorId, tenantId, venueId } = scope;
  const [days, setDays] = useState<LossDays>(() => lastDays(7));
  const [asked, setAsked] = useState<{ days: LossDays; range: { from: string; to: string } } | null>(null);
  const [answer, setAnswer] = useState<{ asked: typeof asked; load: LossesLoad } | null>(null);
  useEffect(() => {
    if (!asked) return;
    const controller = new AbortController();
    void loadLosses(actorUserId, { actorId, tenantId, venueId }, asked.range, controller.signal)
      .then(load => { if (!controller.signal.aborted) setAnswer({ asked, load }); });
    return () => controller.abort();
  }, [asked, actorUserId, actorId, tenantId, venueId]);
  // An answer for other dates is never shown under the dates just chosen.
  const load = asked && answer?.asked === asked ? answer.load : null;
  const chosen = rangeOf(days);
  function show(next: LossDays) { const range = rangeOf(next); setDays(next); if (range) setAsked({ days: next, range }); }
  return <MoreSection title="Losses and comps" hint="What was broken, wasted or given away, by reason.">
    <div className="space-y-md">
      <div role="group" aria-label="Quick dates" className="flex flex-wrap gap-sm">{PRESETS.map(([name, count]) => {
        const preset = lastDays(count), current = asked?.days.first === preset.first && asked.days.last === preset.last;
        return <PressButton key={name} aria-pressed={current} className={current ? styles.selectedButton : ""} onClick={() => show(lastDays(count))}>{name}</PressButton>;
      })}</div>
      <div role="group" aria-label="Other dates" className="space-y-sm">
        <div className="grid gap-sm sm:grid-cols-2">
          <label className="block text-control">First day<input type="date" className={`${INPUT} mt-xs`} value={days.first} onChange={event => setDays({ ...days, first: event.target.value })} /></label>
          <label className="block text-control">Last day<input type="date" className={`${INPUT} mt-xs`} value={days.last} onChange={event => setDays({ ...days, last: event.target.value })} /></label>
        </div>
        {!chosen ? <p role="alert" className="text-control text-risk-ink">Choose a last day on or after the first day, no more than 400 days apart.</p> : null}
        <PressButton disabled={!chosen} onClick={() => show(days)}>Show these days</PressButton>
      </div>
      <p role="status" className={`text-control ${load && load.kind !== "loaded" ? "text-risk-ink" : "text-ink-soft"}`}>{!asked ? "Choose the days to look at."
        : !load ? `Loading losses for ${daysWords(asked.days)}…`
        : load.kind !== "loaded" ? FAILURE[load.kind]
        : `${daysWords(asked.days)}, by this device’s clock. Loaded ${timeInSentence(load.at)}. ${load.losses.entryCount ? `${plural(load.losses.entryCount, "entry", "entries")}.` : "Nothing was recorded as lost or on the house."}`}</p>
      {asked && load ? <PressButton onClick={() => setAsked({ ...asked })}>Load again</PressButton> : null}
      {load?.kind === "loaded" && load.losses.entryCount ? <LossesResult losses={load.losses} /> : null}
    </div>
  </MoreSection>;
}

function LossesResult({ losses }: { losses: Losses }) {
  const groups = [["Lost", losses.totals.filter(row => row.kind !== "comp")], ["On the house", losses.totals.filter(row => row.kind === "comp")]] as const;
  return <div className="space-y-md">
    {groups.map(([title, rows]) => rows.length ? <section key={title} aria-label={title}>
      <h4 className="font-serif text-subheading">{title}</h4>
      <ul className="mt-xs divide-y divide-rule">{rows.map(row => <li key={`${row.kind}:${row.reason}`} className="flex flex-wrap items-baseline justify-between gap-sm py-sm text-control">
        <span className="font-medium">{reasonWord(row)} <span className="font-normal text-ink-soft">({plural(row.entries, "entry", "entries")})</span></span>
        <span className="tabular-nums">{ml(row.amountMl)}{row.wholeBottles ? `, including ${plural(row.wholeBottles, "full bottle")}` : ""}</span></li>)}</ul>
    </section> : null)}
    <details className="text-control"><summary className="min-h-11 cursor-pointer py-sm font-medium focus-ring">{losses.truncated ? `Latest ${losses.entries.length} entries` : "Every entry"}</summary>
      {losses.truncated ? <p className="text-ink-soft">There are too many to list here: these are the latest {losses.entries.length} of {losses.entryCount}. The totals above cover all of them. Choose fewer days to see the rest.</p> : null}
      <ul aria-label="Loss entries" className="grid gap-sm">{losses.entries.map(entry => <li key={entry.eventId} className="min-w-0 rounded-card border border-rule p-sm">
        <p className="break-words font-medium">{entry.identity.wineName}</p>
        <p className="break-words text-ink-soft">{entry.identity.producerName} · {vintageWord(entry.identity)}</p>
        <p>{entry.kind === "comp" ? "On the house: " : ""}{reasonWord(entry)} · {ml(entry.amountMl)}{entry.wholeBottle ? ", full bottle" : ""}</p>
        {entry.note ? <p className="break-words">{entry.note}</p> : null}
        <p className="text-grey"><time dateTime={entry.occurredAt}>{readableTime(entry.occurredAt)}</time></p>
      </li>)}</ul>
    </details>
  </div>;
}
