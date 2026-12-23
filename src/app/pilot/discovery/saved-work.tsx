"use client";
import { PressButton } from "@/components/terroir-ui/press-button";
import type { AdviceCandidate } from "@/domains/pilot/advice/contract";
import type { AdviceConflict, ConflictChoice } from "@/domains/pilot/advice/conflict";
import type { AdviceDraft } from "@/domains/pilot/advice/recovery";
import { localTimeProblem, shownLocalInput } from "@/lib/pilot/local-datetime";
import { venueTimeInSentence } from "../today/venue-time";
import { factsLine, sourceKindLabel, wineLabel } from "./discovery-words";

const SENT = { uncertain: "no clear answer yet", rejected: "not saved", confirmed: "saved" } as const;

function notedWords(observedAt: string) {
  if (!observedAt) return "";
  // A local time the clocks left open is shown as it was typed.
  return localTimeProblem(observedAt) ? shownLocalInput(observedAt).replace("T", " ") || "not settled" : venueTimeInSentence(observedAt) ?? observedAt;
}

/** One version of the work, a line for each thing a person can have typed, chosen or sent. */
function lines(draft: AdviceDraft, stock: readonly AdviceCandidate[]): [name: string, value: string][] {
  const label = (packageId: string) => { const wine = stock.find(c => c.packageId === packageId); return wine ? wineLabel(wine) : "A wine no longer in stock"; };
  const { assertion: a, journal } = draft;
  const sent = journal?.request.command;
  return [
    ["Request", draft.query],
    ["Asking for", draft.task === "pairing" ? "A food pairing" : "An occasion"],
    ["Chosen wines", (draft.selectedPackageIds ?? []).map(label).join("; ")],
    ["Wine facts for", a.packageId ? label(a.packageId) : ""],
    ["Where the facts came from", sourceKindLabel(a.sourceKind)],
    ["Which label, tasting or document", a.sourceRef],
    ["When it was noted", notedWords(a.observedAt)],
    ["Grapes", a.grapes],
    ["Style", a.style === "rose" ? "rosé" : a.style], ["Sweetness", a.sweetness.replaceAll("_", "-")], ["Body", a.body],
    ["Last facts sent", journal && sent ? `${journal.label}. ${sourceKindLabel(sent.sourceKind)}, ${sent.sourceRef}: ${factsLine(sent.facts)} (${SENT[journal.status]})` : ""],
  ];
}

/** Shows where this tab's work and the saved work differ. Nothing is replaced until a person picks one. */
export function SavedWorkChoice({ conflict, stock, busy, onChoose }: { conflict: AdviceConflict; stock: readonly AdviceCandidate[]; busy: boolean; onChoose: (choice: ConflictChoice) => void }) {
  const held = lines(conflict.held, stock);
  const rows = lines(conflict.saved, stock).map(([name, saved], i) => ({ name, saved, held: held[i][1] })).filter(row => row.saved !== row.held);
  return <section aria-labelledby="discovery-conflict-heading" className="mt-md border-t border-rule pt-md">
    <h2 id="discovery-conflict-heading" className="font-serif text-subheading">Two versions of this work</h2>
    <p className="mt-xs">Another tab saved something different. {rows.length ? "This is where they differ." : "They read the same here."}</p>
    <dl className="mt-sm space-y-sm">{rows.map(row => <div key={row.name}>
      <dt className="font-medium">{row.name}</dt>
      <dd className="break-words text-control">Saved: {row.saved || "Nothing"}</dd>
      <dd className="break-words text-control">This tab: {row.held || "Nothing"}</dd>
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
