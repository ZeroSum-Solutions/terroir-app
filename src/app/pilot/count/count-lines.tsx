import { PressButton } from "@/components/terroir-ui/press-button";
import { RECEIVE_ONLY_MISSING } from "@/domains/agents/counted-delivery-words";
import { differenceWords, plural, timeInSentence } from "../service/service-words";
import type { CountGroupLine } from "./count-groups";
import { CountObservationFields } from "./count-observation-fields";

/** "Expected 6 sealed bottles · 2 bottles more than expected", in words rather than a signed number. */
function expectation(line: CountGroupLine): string {
  const unit = line.kind === "bottle" ? "ml" : "bottle";
  const wanted = unit === "ml" ? `${line.expected} ml` : plural(line.expected, "sealed bottle");
  return `Expected ${wanted} · ${line.valid ? line.uneven && line.difference === 0 ? "Same total, but split differently" : differenceWords(Number(line.value), line.expected, unit) : "enter a whole number to compare"}`;
}
/** Says that one number covers several deliveries, and where a difference goes. */
function spreadWords(line: CountGroupLine): string {
  const extra = line.reversed.every(Boolean) ? "" : `, and extra ones go on the newest${line.reversed.includes(true) ? " that wasn’t taken back or replaced" : ""}`;
  const how = line.deliveryOrderKnown ? `: missing bottles come off the oldest delivery first${extra}` : "";
  return `Counted together from ${plural(line.members.length, "delivery", "deliveries")}. If your number differs, Terroir spreads the difference across them${how}.`;
}

/** The numbers an earlier screen saved one delivery at a time, which one total can't show. */
function savedWords(line: CountGroupLine): string {
  const each = line.members.map(member => `${member.value === "" ? "no number" : member.value} (expected ${member.expected})`).join(", ");
  return `Saved earlier, one number per delivery${line.deliveryOrderKnown ? ", oldest first" : ""}: ${each}.`;
}
/** Bottles that look the same on the shelf but belong to another part, or can't be counted here yet. */
function outsideWords({ packages, deliveries }: CountGroupLine["outside"], editable: boolean, stockAt: string | undefined): string {
  return `${stockAt ? `As of ${timeInSentence(stockAt)}, ` : ""}Terroir also has ${plural(packages, "sealed bottle")} of this wine here from ${plural(deliveries, "other delivery", "other deliveries")} not in this count.`
    + (editable ? ` If you count the whole shelf, take ${packages} off before you enter the number. If it holds fewer than ${packages}, enter 0: the other deliveries are then short too, and this count can’t record that.` : "");
}
/** The number was entered against another amount outside this count, so it may be wrong now. */
function outsideChangedWords({ outsideWas, outside }: CountGroupLine): string {
  return `Stock changed since you entered this number: the other deliveries here held ${plural(outsideWas ?? 0, "sealed bottle")} then and hold ${outside.packages} now. Check the number, then tick this line again.`;
}

/** Wine, what tells it apart, then place. The short ref, shown only when needed, keeps two lines that still read alike apart. */
export function CountLineCard({ line, tail, sameName, stockAt, inputDisabled, reviewDisabled, onValue, onReview }: {
  line: CountGroupLine; tail: string; sameName: boolean; stockAt?: string; inputDisabled: boolean; reviewDisabled: boolean;
  onValue: (value: string) => void; onReview: (checked: boolean) => void;
}) {
  return <section className="rounded-card border border-rule bg-surface p-md shadow-card">
    <p className="break-words font-serif text-body-lg">{line.name}</p>
    {line.details ? <p className="break-words text-control">{line.details}</p> : null}
    <p className="break-words text-control text-ink-soft">{line.location}{sameName ? ` · ref ${tail}` : ""}</p>
    <CountObservationFields line={line} wine={line.wine} place={line.location} tail={tail} value={line.value}
      inputDisabled={inputDisabled} reviewDisabled={reviewDisabled} onValue={onValue} onReview={onReview}>
      <p className="mt-xs text-control">{expectation(line)}</p>
      {line.outside.packages > 0 ? <p data-count-outside className="mt-xs text-control font-medium">{outsideWords(line.outside, !inputDisabled, stockAt)}</p> : null}
      {line.outsideWas !== null ? <p data-count-outside-changed className="mt-xs text-control font-medium text-risk-ink">{outsideChangedWords(line)}</p> : null}
      {line.savedApart ? <div data-count-saved-apart className="mt-xs text-control">
        <p className="font-medium">{savedWords(line)} {line.uneven ? "Recording uses these numbers, so stock changes for each delivery that differs." : "Enter one number for all of them."}</p>
        {line.uneven ? <PressButton type="button" className="mt-xs px-sm" disabled={inputDisabled} aria-label={`Use ${line.value} as one number for ${line.wine} at ${line.location}, ref ${tail}`}
          onClick={() => onValue(line.value)}>Use {line.value} as one number</PressButton> : null}
      </div> : null}
      {line.members.length > 1 && !line.uneven ? <p className="mt-xs text-control text-ink-soft">{spreadWords(line)}</p> : null}
    {line.reversed.every(Boolean) ? <p className="mt-xs text-control font-medium">{line.members.length > 1 ? "These deliveries were" : "This delivery was"} taken back or replaced, so nothing can be added here. Extra bottles must be received. {RECEIVE_ONLY_MISSING}</p> : null}
    </CountObservationFields>
  </section>;
}
