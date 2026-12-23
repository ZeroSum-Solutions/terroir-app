"use client";
import type { ReactNode } from "react";
import { SelectField } from "@/components/terroir-ui/select-field";
import type { CountForm } from "@/domains/custody/count-form";
import { plural, timeInSentence } from "../service/service-words";
import styles from "../service/pilot-flow.module.css";
import { INPUT } from "./count-observation-fields";
import type { CountLine, CountView } from "./count-progress";
import { VIEW_NAMES } from "./count-walk-summary";

const STEPS = ["Start a count", "Count each place", "Record the count"] as const;

/** Where the person is in the count: text only, the current step is announced. */
export function CountSteps({ step }: { step: 1 | 2 | 3 }) {
  return <ol aria-label="Count steps" className="flex flex-wrap gap-x-md gap-y-xs text-control">
    {STEPS.map((label, index) => {
      const number = index + 1;
      return <li key={label} aria-current={number === step ? "step" : undefined} className={number === step ? "font-medium" : "text-ink-soft"}>
        {number}. {label}{number < step ? " · done" : ""}
      </li>;
    })}
  </ol>;
}

/** The heading that says where the count stands; focus lands here once an entry is confirmed. */
export const COUNT_HEADING_ID = "count-session-heading";

export function CountSessionCard({ form, retired, waiting, unsupported, recorded }: { form: CountForm; retired: boolean; /** It was sent and has no answer yet. */ waiting: boolean; unsupported: boolean; recorded: boolean }) {
  return <div className="rounded-card border border-rule bg-surface shadow-card p-md">
    <h3 id={COUNT_HEADING_ID} tabIndex={-1} className="rounded-sm font-serif text-subheading focus-ring">{recorded ? "Count recorded" : retired ? "Closed count" : "Counting now"}</h3>
    <p className="mt-xs text-control">Expected numbers are the stock as of {timeInSentence(form.session.cutoff)}.{recorded || retired ? "" : " If a bottle on this list is poured, moved or changed after that, the count can’t be recorded and you’ll need to start again."}</p>
    {retired && !recorded && <p role="status" className="mt-sm text-control text-risk-ink">{waiting ? "This count was closed after it was sent, so it may still be recorded. See the message at the top." : "This count was closed. You can read its numbers, but it can’t be recorded. Clear it to start a new count."}</p>}
    {unsupported && <p role="status" className="mt-sm text-control text-risk-ink">A place in this count holds more than 1,000 sealed bottles of one wine, which this screen can&rsquo;t record. Clear this count and plan a smaller one.</p>}
    {recorded ? <p className="mt-sm text-control">Count recorded. Stock was updated to match your count at the time. Start another count when you&rsquo;re ready.</p> : null}
  </div>;
}

export function CountProgressPanel({ lines, progress, shown, query, place, view, onQuery, onPlace, onView, children }: {
  lines: CountLine[]; progress: { total: number; reviewed: number; remaining: number; discrepancies: number; invalid: number }; shown: number;
  query: string; place: string; view: CountView; onQuery: (value: string) => void; onPlace: (value: string) => void; onView: (value: CountView) => void; children: ReactNode;
}) {
  const parts = [`${progress.reviewed} of ${progress.total} checked`, `${progress.remaining} to go`,
    `${progress.discrepancies} different from expected`, ...(progress.invalid ? [`${progress.invalid} need a number`] : [])];
  return <div className="mt-md grid gap-md rounded-card border border-rule bg-surface p-md shadow-card" aria-label="Count progress">
    <p role="status" aria-atomic="true" className="text-control">{parts.join(" · ")}</p>
    <div className={styles.gauge} role="progressbar" aria-label="Lines checked" aria-valuemin={0} aria-valuemax={progress.total || 1} aria-valuenow={progress.reviewed}>
      <div className={styles.gaugeFill} style={{ transform: `scaleX(${progress.reviewed / (progress.total || 1)})` }} />
    </div>
    <p className="text-control text-ink-soft">Each line starts at the expected number. Look at the shelf, change the number if it differs, then tick the line. Changing a number clears its tick.</p>
    <label className="grid gap-xs text-control">Find a wine or place<input className={INPUT} type="search" value={query} onChange={event => onQuery(event.target.value)} /></label>
    <div className="grid gap-md sm:grid-cols-2">
      <label className="grid gap-xs text-control">Place<SelectField className={INPUT} value={place} onChange={event => onPlace(event.target.value)}><option value="">All places</option>{[...new Set(lines.map(line => line.location))].sort().map(location => <option key={location} value={location}>{location}</option>)}</SelectField></label>
      <label className="grid gap-xs text-control">Show<SelectField className={INPUT} value={view} onChange={event => onView(event.target.value as CountView)}>{(Object.keys(VIEW_NAMES) as CountView[]).map(key => <option key={key} value={key}>{VIEW_NAMES[key]}</option>)}</SelectField></label>
    </div>
    {children}
    <p className="text-control text-ink-soft">Showing {shown} of {plural(progress.total, "line")}. Recording the count includes every line, even hidden ones.</p>
    {shown === 0 && <p className="text-control">Nothing matches. Change the search or filters to keep counting.</p>}
  </div>;
}
