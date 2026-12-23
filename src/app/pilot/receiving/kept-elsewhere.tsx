"use client";
import { PressButton } from "@/components/terroir-ui/press-button";
import type { DeliveryDraft, DeliveryRow } from "@/domains/pilot/receiving/delivery-review";
import { wineWords } from "./delivery-list/list-words";
import { PANEL } from "./receiving-styles";

const STATUS: Record<DeliveryRow["status"], string> = {
  review: "not saved yet", prepared: "waiting for an answer", legacy_pending: "waiting for an answer",
  recorded: "saved to stock", legacy_recorded: "saved to stock", zero: "none accepted",
};
const DIFFERS: Record<DeliveryRow["disposition"], string | null> = { none: null, delivery_difference: "different from the order", excluded: "turned away", damage: "damaged", substitution: "substituted" };
const said = (row: DeliveryRow | undefined) => row
  ? [row.product || "no wine written", `ordered ${row.planned || "unknown"}`, `arrived ${row.arrived || "unknown"}`, `accepted ${row.accepted || "unknown"}`, `turned away ${row.excluded || "unknown"}`,
      row.candidate ? `matched to ${wineWords(row.candidate)}` : "no wine chosen", row.sourceRef || "no invoice number", ...(DIFFERS[row.disposition] ? [DIFFERS[row.disposition]] : []), ...(row.note ? [row.note] : []), STATUS[row.status]].join(" · ")
  : "This row isn’t there.";
/** Two catalog entries can read the same, and only one of them is the wine that goes into stock. */
const otherEntry = (saved?: DeliveryRow, mine?: DeliveryRow) => Boolean(saved?.candidate && mine?.candidate) && (saved!.candidate!.packageId !== mine!.candidate!.packageId || saved!.candidate!.approvalId !== mine!.candidate!.approvalId);

/** Two tabs changed one delivery list. Both versions of every row that differs are shown, and the person says which list stays. */
export function ListKeptElsewhere({ saved, mine, disabled, onKeep }: { saved: DeliveryDraft; mine: DeliveryDraft; disabled: boolean; onKeep: (keep: "saved" | "mine") => void }) {
  const ids = [...new Set([...saved.rows, ...mine.rows].map((row) => row.id))];
  const pairs = ids.map((id) => ({ id, saved: saved.rows.find((row) => row.id === id), mine: mine.rows.find((row) => row.id === id) }))
    .filter((pair) => said(pair.saved) !== said(pair.mine) || otherEntry(pair.saved, pair.mine));
  return <section aria-labelledby="receiving-list-elsewhere" className={PANEL}>
    <h2 id="receiving-list-elsewhere" className="font-serif text-heading-sm">This delivery list changed in another tab</h2>
    <p role="alert" className="mt-xs text-body text-ink-soft">Your last change here isn’t kept yet. Choose which list to keep. Nothing is sent to stock by choosing.</p>
    {pairs.length ? <ul className="mt-md space-y-sm">{pairs.map((pair) => <li key={pair.id} className="rounded-card border border-rule p-md text-body-sm">
      <p className="break-words"><span className="font-medium">Saved list:</span> {said(pair.saved)}</p>
      <p className="mt-xs break-words"><span className="font-medium">Your list here:</span> {said(pair.mine)}</p>
      {otherEntry(pair.saved, pair.mine) ? <p className="mt-xs break-words">The two lists use different catalog entries for this wine.</p> : null}
    </li>)}</ul> : <p className="mt-md text-body-sm text-ink-soft">Every row says the same in both lists. Only which rows were checked, or which one is open, differs.</p>}
    <div className="mt-md flex flex-wrap gap-sm">
      <PressButton disabled={disabled} onClick={() => onKeep("saved")}>Use the saved list</PressButton>
      <PressButton disabled={disabled} onClick={() => onKeep("mine")}>Keep my list</PressButton>
    </div>
  </section>;
}
