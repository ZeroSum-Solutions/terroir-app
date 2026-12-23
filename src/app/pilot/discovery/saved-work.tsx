"use client";
import { PressButton } from "@/components/terroir-ui/press-button";
import type { AdviceCandidate } from "@/domains/pilot/advice/contract";
import type { AdviceConflict, ConflictChoice } from "@/domains/pilot/advice/conflict";
import type { AdviceDraft } from "@/domains/pilot/advice/recovery";
import { localTimeProblem, readInstant, shownLocalInput } from "@/lib/pilot/local-datetime";
import { factsLine, notedWords, sourceKindLabel, wineLabel } from "./discovery-words";

const SENT = { uncertain: "no clear answer yet", rejected: "not saved", confirmed: "saved" } as const;

function typedTimeWords(observedAt: string) {
  if (!observedAt) return "";
  // A local time the clocks left open is shown as it was typed.
  return localTimeProblem(observedAt) ? shownLocalInput(observedAt).replace("T", " ") || "not settled" : notedWords(observedAt) ?? observedAt;
}

type Line = [name: string, words: string, /** What is really kept, when two different values can read the same. */ value?: unknown];
/** One version of the work, a line for each thing a person can have typed, chosen or sent. */
function lines(draft: AdviceDraft, stock: readonly AdviceCandidate[] | null): Line[] {
  const label = (packageId: string) => { const wine = stock?.find(c => c.packageId === packageId); return wine ? wineLabel(wine) : stock ? "A wine no longer in stock" : "A wine that can’t be named while stock can’t be read"; };
  const { assertion: a, journal } = draft;
  const sent = journal?.request.command;
  return [
    ["Request", draft.query],
    ["Asking for", draft.task === "pairing" ? "A food pairing" : "An occasion"],
    ["Chosen wines", (draft.selectedPackageIds ?? []).map(label).join("; "), draft.selectedPackageIds ?? []],
    ["Wine facts for", a.packageId ? label(a.packageId) : "", a.packageId],
    ["Where the facts came from", sourceKindLabel(a.sourceKind)],
    ["Which label, tasting or document", a.sourceRef],
    ["When it was noted", typedTimeWords(a.observedAt), localTimeProblem(a.observedAt) ? a.observedAt : readInstant(a.observedAt) || a.observedAt],
    ["Grapes", a.grapes],
    ["Style", a.style === "rose" ? "rosé" : a.style], ["Sweetness", a.sweetness.replaceAll("_", "-")], ["Body", a.body],
    ["Last facts sent", journal && sent ? `${journal.label}. ${sourceKindLabel(sent.sourceKind)}, ${sent.sourceRef}, noted ${notedWords(sent.observedAt) ?? "on an unknown date"}: ${factsLine(sent.facts)} (${SENT[journal.status]})` : "", journal],
  ];
}

/** Shows where this tab's work and the saved work differ. Nothing is replaced until a person picks one. */
export function SavedWorkChoice({ conflict, moved, stock, busy, onChoose }: { conflict: AdviceConflict; /** Another tab changed the saved copy after this one read it. */ moved: boolean; /** Null while stock can't be read. */ stock: readonly AdviceCandidate[] | null; busy: boolean; onChoose: (choice: ConflictChoice) => void }) {
  const held = lines(conflict.held, stock);
  const rows = lines(conflict.saved, stock).flatMap(([name, saved, value = saved], i) => {
    const [, words, other = words] = held[i];
    return JSON.stringify(value) === JSON.stringify(other) ? [] : [{ name, saved, held: words }];
  });
  return <section aria-labelledby="discovery-conflict-heading" className="mt-md border-t border-current/25 pt-md">
    <h2 id="discovery-conflict-heading" className="font-serif text-subheading">Two versions of this work</h2>
    <p className="mt-xs">{moved ? "Another tab saved something different." : "The copy saved in this browser is different from this tab’s."} {rows.length ? "This is where they differ." : "Nothing you typed, chose or sent is different."}</p>
    <dl className="mt-sm space-y-sm">{rows.map(row => <div key={row.name}>
      <dt className="font-medium">{row.name}</dt>
      <dd className="break-words text-control">Saved: {row.saved || "Nothing"}</dd>
      <dd className="break-words text-control">This tab: {row.held || "Nothing"}</dd>
      {row.saved === row.held ? <dd className="text-control">These read the same here, but they are not the same.</dd> : null}
    </div>)}</dl>
    {conflict.bothUnanswered
      ? <p className="mt-sm">Each version has wine facts that were sent and got no clear answer, so neither can be dropped yet. Keep this tab open. Open Discover in another tab, send the saved facts again there, then check saved work again here.</p>
      : <>
        <p className="mt-sm">The version you don’t choose is removed for good. Wine facts that were sent and are still waiting for an answer stay either way.</p>
        <div className="mt-sm flex flex-wrap gap-sm">
          <PressButton disabled={busy} onClick={() => onChoose("saved")}>Use the saved version</PressButton>
          <PressButton disabled={busy} onClick={() => onChoose("held")}>Use this tab’s version</PressButton>
        </div>
      </>}
  </section>;
}
