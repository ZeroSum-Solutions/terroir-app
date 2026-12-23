import { differenceWords, plural } from "../service/service-words";
import type { CountGroupLine } from "./count-groups";
import { CountObservationFields } from "./count-observation-fields";

/** "Expected 6 sealed bottles · 2 bottles more than expected", in words rather than a signed number. */
function expectation(line: CountGroupLine): string {
  const unit = line.kind === "bottle" ? "ml" : "bottle";
  const wanted = unit === "ml" ? `${line.expected} ml` : plural(line.expected, "sealed bottle");
  return `Expected ${wanted} · ${/^[0-9]{1,10}$/.test(line.value) ? differenceWords(Number(line.value), line.expected, unit) : "enter a whole number to compare"}`;
}
/** Says that one number covers several deliveries, and where a difference goes. */
function spreadWords(line: CountGroupLine): string {
  const how = line.deliveryOrderKnown ? ": missing bottles come off the oldest delivery first, and extra ones go on the newest" : "";
  return `Counted together from ${plural(line.members.length, "delivery", "deliveries")}. If your number differs, Terroir spreads the difference across them${how}.`;
}

/** Wine, what tells it apart, then place. The short ref, shown only when needed, keeps two lines that still read alike apart. */
export function CountLineCard({ line, tail, sameName, inputDisabled, reviewDisabled, onValue, onReview }: {
  line: CountGroupLine; tail: string; sameName: boolean; inputDisabled: boolean; reviewDisabled: boolean;
  onValue: (value: string) => void; onReview: (checked: boolean) => void;
}) {
  return <section className="rounded-card border border-rule bg-surface p-md shadow-card">
    <p className="break-words font-serif text-body-lg">{line.name}</p>
    {line.details ? <p className="break-words text-control">{line.details}</p> : null}
    <p className="break-words text-control text-ink-soft">{line.location}{sameName ? ` · ref ${tail}` : ""}</p>
    <CountObservationFields line={line} wine={line.wine} place={line.location} tail={tail} value={line.value}
      inputDisabled={inputDisabled} reviewDisabled={reviewDisabled} onValue={onValue} onReview={onReview}>
      <p className="mt-xs text-control">{expectation(line)}</p>
      {line.members.length > 1 ? <p className="mt-xs text-control text-ink-soft">{spreadWords(line)}</p> : null}
    </CountObservationFields>
  </section>;
}
