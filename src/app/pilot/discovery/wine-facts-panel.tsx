"use client";
import { PressButton } from "@/components/terroir-ui/press-button";
import { SelectField } from "@/components/terroir-ui/select-field";
import { ActionIsland } from "@/components/terroir-ui/action-island";
import type { AdviceCandidate } from "@/domains/pilot/advice/contract";
import type { AdviceDraft } from "@/domains/pilot/advice/recovery";
import { LOCAL_INPUT_MAX, localTimeProblem, readInstant, readLocalInput, repeatedHour, shownLocalInput } from "@/lib/pilot/local-datetime";
import { CONFIRM_WORD_INPUT, confirmWord } from "@/lib/pilot/confirm-word";
import { INPUT, factsLine, notedTimeProblem, notedWords, sourceKindLabel, wineLabel } from "./discovery-words";

export const CONFIRM_WORD = "SAVE";
type Journal = NonNullable<AdviceDraft["journal"]>;
type Assertion = AdviceDraft["assertion"];

/** The last wine facts sent from this browser, and whether the server confirmed them. */
export function FactsOutcome({ journal, sending, busy, blocked, canAssert, onRetry, onClear }: { journal: Journal; /** The facts are on their way, so no answer is missing yet. */ sending: boolean; busy: boolean; blocked: boolean; canAssert: boolean; onRetry: () => void; onClear: () => void }) {
  const pending = journal.status === "uncertain";
  const command = journal.request.command;
  return <section id="discovery-facts-outcome" tabIndex={-1} aria-live="polite" className="rounded-card bg-surface p-md focus-ring">
    <h2 className="font-serif text-subheading">{sending ? "Sending wine facts" : pending ? "Not sure the wine facts were saved" : journal.status === "confirmed" ? "Wine facts saved" : "Wine facts not saved"}</h2>
    <p className="mt-xs break-words">{journal.label}</p>
    <p className="mt-xs break-words text-control">{sourceKindLabel(command.sourceKind)} · {command.sourceRef} · noted {notedWords(command.observedAt) ?? "on an unknown date"}</p>
    <p className="mt-xs break-words text-control">{factsLine(command.facts)}</p>
    {sending && <p className="mt-xs text-control">Waiting for an answer. Keep this page open.</p>}
    {pending && !sending && <>
      <p className="mt-xs text-control">The last send got no clear answer. Sending again sends exactly the same request.</p>
      <PressButton className="mt-sm" disabled={busy || blocked || !canAssert} onClick={onRetry}>Send the same facts again</PressButton>
    </>}
    {journal.status === "rejected" && <>
      <p className="mt-xs text-control">These facts were checked and refused, so nothing was saved. The wine may no longer be approved here, or a detail may need correcting.</p>
      <PressButton className="mt-sm" disabled={busy || blocked} onClick={onClear}>Clear and start again</PressButton>
    </>}
  </section>;
}

type FormProps = {
  assertion: Assertion; selected: AdviceCandidate | undefined; busy: boolean; blocked: boolean; /** Opened from a wine, so it starts open and takes the focus. */ startOpen?: boolean;
  consent: boolean; word: string; onConsent: (v: boolean) => void; onWord: (v: string) => void;
  onChange: (patch: Partial<Assertion>) => void; onSubmit: () => void;
};

const SELECTS = [
  ["style", "Style", [["red", "Red"], ["white", "White"], ["rose", "Rosé"], ["sparkling", "Sparkling"], ["fortified", "Fortified"]]],
  ["sweetness", "Sweetness", [["dry", "Dry"], ["off_dry", "Off-dry"], ["sweet", "Sweet"]]],
  ["body", "Body", [["light", "Light"], ["medium", "Medium"], ["full", "Full"]]],
] as const;

/** Records wine facts from a named source. Saved facts are permanent, so it asks for a tick and a typed word. */
export function FactsForm(p: FormProps) {
  const off = p.blocked || p.busy;
  const noted = p.assertion.observedAt, problem = localTimeProblem(noted), hour = repeatedHour(noted);
  const side = !hour || problem ? "" : readInstant(noted) === readInstant(hour.after) ? "after" : "before";
  return <ActionIsland title="Record wine facts from a source" label="Record wine facts" defaultOpen={p.startOpen} dirty={p.blocked} blockedMessage="Keep these facts until the save is confirmed.">
    <div className="space-y-sm">
      <p>Saved facts can&apos;t be edited later. They record what your source says on the date you noted it, not a universal truth.</p>
      <p className="break-words">{p.selected ? wineLabel(p.selected) : "Open a wine in the stock list and choose “Record facts for this wine” first."}</p>
      <label className="block">Where it came from
        <SelectField aria-label="Where it came from" className={INPUT} disabled={off} value={p.assertion.sourceKind} onChange={e => p.onChange({ sourceKind: e.target.value as Assertion["sourceKind"] })}>
          <option value="owner_label">Label</option>
          <option value="owner_tasting">Team tasting</option>
          <option value="producer_document">Producer document</option>
        </SelectField>
      </label>
      <label className="block">Which label, tasting or document
        <input aria-label="Which label, tasting or document" className={INPUT} maxLength={1000} value={p.assertion.sourceRef} disabled={off} onChange={e => p.onChange({ sourceRef: e.target.value })} />
      </label>
      <label className="block">When you noted it
        <input type="datetime-local" max={LOCAL_INPUT_MAX} aria-label="When you noted it" className={INPUT} value={shownLocalInput(noted)} disabled={off} aria-invalid={problem ? true : undefined} aria-describedby={problem ? "facts-noted-problem" : undefined} onChange={e => p.onChange({ observedAt: readLocalInput(e.target.value, noted) })} />
      </label>
      {problem ? <p id="facts-noted-problem" role="alert" className="text-control text-risk-ink">{notedTimeProblem(problem)}</p> : null}
      {hour ? <label className="block">Before or after the clocks went back?
        <SelectField aria-label="Before or after the clocks went back?" className={INPUT} disabled={off} value={side} onChange={e => p.onChange({ observedAt: e.target.value === "after" ? hour.after : hour.before })}>
          {!side && <option value="">This time happened twice. Choose one</option>}
          <option value="before">Before, the first time</option>
          <option value="after">After, the second time</option>
        </SelectField>
      </label> : null}
      <label className="block">Grapes, separated by commas
        <input aria-label="Grapes, separated by commas" className={INPUT} maxLength={2000} value={p.assertion.grapes} disabled={off} onChange={e => p.onChange({ grapes: e.target.value })} />
      </label>
      {SELECTS.map(([field, label, values]) => <label key={field} className="block">{label}
        <SelectField aria-label={label} className={INPUT} value={p.assertion[field]} disabled={off} onChange={e => p.onChange({ [field]: e.target.value })}>
          <option value="">Not known</option>
          {values.map(([value, text]) => <option key={value} value={value}>{text}</option>)}
        </SelectField>
      </label>)}
      <label className="flex min-h-11 items-start gap-sm">
        <input type="checkbox" className="mt-xs size-5 shrink-0" checked={p.consent} disabled={off} onChange={e => p.onConsent(e.target.checked)} />
        <span>I have the right to share this source, and I agree these wine facts are saved permanently.</span>
      </label>
      <label className="block">Type {CONFIRM_WORD} to confirm
        <input aria-label={`Type ${CONFIRM_WORD} to confirm`} {...CONFIRM_WORD_INPUT} className={INPUT} value={p.word} maxLength={6} disabled={off} onChange={e => p.onWord(confirmWord(e.target.value))} />
      </label>
      <PressButton disabled={off || !p.selected || problem !== null || !p.consent || p.word !== CONFIRM_WORD} onClick={p.onSubmit}>Save wine facts</PressButton>
    </div>
  </ActionIsland>;
}
