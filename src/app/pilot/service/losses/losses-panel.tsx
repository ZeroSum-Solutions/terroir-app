"use client";

import { useEffect, useId, useState } from "react";
import { PressButton } from "@/components/terroir-ui/press-button";
import type { CustodyScope } from "@/domains/custody/contract";
import type { LossEntry, Losses, LossTotal } from "@/domains/custody/losses";
import styles from "../pilot-flow.module.css";
import { INPUT } from "../service-bottle-card";
import { MoreSection } from "../service-more";
import { plural, readableTime, refsFor, timeInSentence, vintageWord } from "../service-words";
import { COMP_WORD, WRITE_OFF_WORD } from "../write-off/write-off-words";
import { lastDays, loadLosses, MAX_LOSS_DAYS, rangeOf, type LossDays, type LossesLoad } from "./losses-client-api";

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
export function LossesPanel({ actorUserId, scope, revision = null }: { actorUserId: string; scope: CustodyScope; /** Changes when an entry is confirmed here. */ revision?: string | null }) {
  const { actorId, tenantId, venueId } = scope, owner = [actorUserId, actorId, tenantId, venueId].join(":"), rule = useId();
  const [days, setDays] = useState<LossDays>(() => lastDays(7));
  const [asked, setAsked] = useState<{ owner: string; revision: string | null; days: LossDays; range: { from: string; to: string } } | null>(null);
  const [answer, setAnswer] = useState<{ asked: typeof asked; load: LossesLoad } | null>(null);
  useEffect(() => {
    if (!asked || asked.owner !== owner) return;
    const controller = new AbortController();
    void loadLosses(actorUserId, { actorId, tenantId, venueId }, asked.range, controller.signal)
      .then(load => { if (!controller.signal.aborted) setAnswer({ asked, load }); });
    return () => controller.abort();
  }, [asked, owner, actorUserId, actorId, tenantId, venueId]);
  // An answer for other dates, another account or another venue is never shown under these.
  const current = asked?.owner === owner ? asked : null, load = current && answer?.asked === current ? answer.load : null;
  const chosen = rangeOf(days), edited = !!current && (current.days.first !== days.first || current.days.last !== days.last);
  const behind = !edited && load?.kind === "loaded" && current?.revision !== revision;
  function show(next: LossDays) { const range = rangeOf(next); setDays(next); if (range) setAsked({ owner, revision, days: next, range }); }
  return <MoreSection title="Losses and comps" hint="What was broken, wasted or given away, by reason.">
    <div className="space-y-md">
      <div role="group" aria-label="Quick dates" className="flex flex-wrap gap-sm">{PRESETS.map(([name, count]) => {
        const preset = lastDays(count), pressed = !edited && current?.days.first === preset.first && current.days.last === preset.last;
        return <PressButton key={name} aria-pressed={pressed} className={pressed ? styles.selectedButton : ""} onClick={() => show(lastDays(count))}>{name}</PressButton>;
      })}</div>
      <div role="group" aria-label="Other dates" className="space-y-sm">
        <div className="grid gap-sm sm:grid-cols-2">
          <label className="block text-control">First day<input type="date" aria-invalid={!chosen} aria-describedby={chosen ? undefined : rule} className={`${INPUT} mt-xs`} value={days.first} onChange={event => setDays({ ...days, first: event.target.value })} /></label>
          <label className="block text-control">Last day<input type="date" aria-invalid={!chosen} aria-describedby={chosen ? undefined : rule} className={`${INPUT} mt-xs`} value={days.last} onChange={event => setDays({ ...days, last: event.target.value })} /></label>
        </div>
        {!chosen ? <p id={rule} role="alert" className="text-control text-risk-ink">Choose a last day on or after the first day, up to {MAX_LOSS_DAYS} days in all.</p> : null}
        <PressButton disabled={!chosen} onClick={() => show(days)}>Show these days</PressButton>
      </div>
      <p role="status" className={`text-control ${!edited && load && (load.kind !== "loaded" || behind) ? "text-risk-ink" : "text-ink-soft"}`}>{!current ? "Choose the days to look at."
        : edited ? "The days changed. Press “Show these days” to load them."
        : !load ? `Loading losses for ${daysWords(current.days)}…`
        : load.kind !== "loaded" ? FAILURE[load.kind]
        : `${behind ? "An entry was recorded after this was loaded, so these totals may be out of date. Load again to see it. " : ""}${daysWords(current.days)}, by this device’s clock. Loaded ${timeInSentence(load.at)}. ${load.losses.entryCount ? `${plural(load.losses.entryCount, "entry", "entries")}${load.losses.truncated ? `, of which the latest ${load.losses.entries.length} are listed` : ""}.` : "Nothing was recorded as lost or on the house."}`}</p>
      {/* Stays through a reload, so the keyboard keeps its place. */}
      {current && !edited ? <PressButton aria-disabled={!load} className="aria-disabled:cursor-not-allowed aria-disabled:border-rule aria-disabled:text-ink-disabled" onClick={() => { if (load) show(current.days); }}>Load again</PressButton> : null}
      {!edited && load?.kind === "loaded" && load.losses.entryCount ? <LossesResult losses={load.losses} /> : null}
    </div>
  </MoreSection>;
}

function LossesResult({ losses }: { losses: Losses }) {
  const groups = [["Lost", losses.totals.filter(row => row.kind !== "comp")], ["On the house", losses.totals.filter(row => row.kind === "comp")]] as const;
  const shown = losses.entries.length, bottleRef = refsFor(losses.entries.map(entry => entry.bottleId)), entryRef = refsFor(losses.entries.map(entry => entry.eventId));
  return <div className="space-y-md">
    {losses.truncated ? <p className="text-control">Showing the latest {shown} of {losses.entryCount}. Totals cover all {losses.entryCount}.</p> : null}
    {groups.map(([title, rows]) => rows.length ? <section key={title} aria-label={title}>
      <h3 className="font-serif text-subheading">{title}</h3>
      <ul className="mt-xs divide-y divide-rule">{rows.map(row => <li key={`${row.kind}:${row.reason}`} className="flex flex-wrap items-baseline justify-between gap-sm py-sm text-control">
        <span className="font-medium">{reasonWord(row)} <span className="font-normal text-ink-soft">({plural(row.entries, "entry", "entries")})</span></span>
        <span className="tabular-nums">{ml(row.amountMl)}{row.wholeBottles ? `, including ${plural(row.wholeBottles, "full bottle")}` : ""}</span></li>)}</ul>
    </section> : null)}
    <details className="text-control"><summary className="min-h-11 cursor-pointer py-sm font-medium focus-ring">{losses.truncated ? `Latest ${plural(shown, "entry", "entries")}` : "Every entry"}</summary>
      {losses.truncated ? <p className="text-ink-soft">There are too many to list here. Choose fewer days to see the rest.</p> : null}
      <ul aria-label="Loss entries" className="grid gap-sm">{losses.entries.map(entry => <li key={entry.eventId} className="min-w-0 rounded-card border border-rule p-sm">
        <p className="break-words font-medium">{entry.identity.wineName}</p>
        <p className="break-words text-ink-soft">{entry.identity.producerName} · {vintageWord(entry.identity)}</p>
        <p>{entry.kind === "comp" ? "On the house: " : ""}{reasonWord(entry)} · {ml(entry.amountMl)}{entry.wholeBottle ? ", full bottle" : ""}</p>
        {entry.note ? <p className="break-words">{entry.note}</p> : null}
        <p className="break-words text-ink-soft">Bottle <span className="font-mono">{bottleRef(entry.bottleId)}</span> · entry <span className="font-mono">{entryRef(entry.eventId)}</span></p>
        <p className="text-grey"><time dateTime={entry.occurredAt}>{readableTime(entry.occurredAt)}</time></p>
      </li>)}</ul>
    </details>
  </div>;
}
