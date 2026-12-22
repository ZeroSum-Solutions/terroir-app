import { differenceWords, plural } from "../service/service-words";
import { countLotTargetKey, type CountForm } from "@/domains/custody/count-form";
import { OPEN, PLACE, SEALED, type CountLine } from "./count-progress";
import { CountObservationFields, countTails } from "./count-observation-fields";

function wholeTarget(value: string | undefined): number {
  if (value === undefined || !/^[0-9]{1,10}$/.test(value)) throw new Error("invalid_target");
  const parsed = Number(value);
  if (!Number.isSafeInteger(parsed)) throw new Error("invalid_target");
  return parsed;
}
/** "Expected 6 sealed bottles · 2 bottles more than expected", in words rather than a signed number. */
function expectation(value: string | undefined, expected: number, unit: "ml" | "bottle"): string {
  const wanted = unit === "ml" ? `${expected} ml` : plural(expected, "sealed bottle");
  try { return `Expected ${wanted} · ${differenceWords(wholeTarget(value), expected, unit)}`; } catch { return `Expected ${wanted} · enter a whole number to compare`; }
}

/** Shortest unique ID tails for every line in the cutoff, so accessible names never repeat. */
export function countFormTails(form: CountForm | null): Map<string, string> {
  if (!form) return new Map<string, string>();
  return countTails([...form.session.bottles.map(bottle => { const row = form.session.display?.bottles.find(item => item.bottleId === bottle.bottleId);
    return { key: `bottle:${bottle.bottleId}`, name: `bottle ${row?.wineName ?? OPEN} at ${row?.locationLabel ?? PLACE}`, parts: [bottle.bottleId] }; }),
    ...form.session.lots.map(lot => { const row = form.session.display?.lots.find(item => item.lotId === lot.lotId && item.custodyLocationId === lot.custodyLocationId);
      return { key: `lot:${lot.lotId}:${lot.custodyLocationId}`, name: `lot ${row?.wineName ?? SEALED} at ${row?.locationLabel ?? PLACE}`, parts: [lot.lotId, lot.custodyLocationId] }; })]);
}

type LineProps = {
  form: CountForm; line: CountLine; tail: string; sameName: boolean; inputDisabled: boolean; reviewDisabled: boolean;
  onValue: (value: string) => void; onReview: (checked: boolean) => void;
};

/** Wine, then place. The short ref, shown only when needed, keeps two lines with the same wine and place apart. */
function LineHead({ wine, place, tail }: { wine: string; place: string; tail?: string }) {
  return <><p className="break-words font-serif text-body-lg">{wine}</p><p className="break-words text-control text-ink-soft">{place}{tail ? ` · ref ${tail}` : ""}</p></>;
}

export function CountBottleLine({ form, line, tail, sameName, inputDisabled, reviewDisabled, onValue, onReview }: LineProps) {
  const bottle = form.session.bottles.find(item => item.bottleId === line.id)!;
  const row = form.session.display?.bottles.find((item) => item.bottleId === bottle.bottleId);
  const wine = row?.wineName ?? OPEN, place = row?.locationLabel ?? PLACE;
  return <section className="rounded-card border border-rule bg-surface p-md shadow-card"><LineHead wine={wine} place={place} tail={sameName ? tail : undefined} /><CountObservationFields line={line} wine={wine} place={place} tail={tail} value={form.openTargets[bottle.bottleId] ?? ""}
    inputDisabled={inputDisabled} reviewDisabled={reviewDisabled} onValue={onValue} onReview={onReview}><p className="mt-xs text-control">{expectation(form.openTargets[bottle.bottleId], bottle.remainingMl, "ml")}</p></CountObservationFields></section>;
}

export function CountLotLine({ form, line, tail, sameName, inputDisabled, reviewDisabled, onValue, onReview }: LineProps) {
  const lot = form.session.lots.find(item => item.lotId === line.id && item.custodyLocationId === line.locationId)!;
  const row = form.session.display?.lots.find((item) => item.lotId === lot.lotId && item.custodyLocationId === lot.custodyLocationId);
  const wine = row?.wineName ?? SEALED, place = row?.locationLabel ?? PLACE;
  return <section className="rounded-card border border-rule bg-surface p-md shadow-card"><LineHead wine={wine} place={place} tail={sameName ? tail : undefined} /><CountObservationFields line={line} wine={wine} place={place} tail={tail} value={form.sealedTargets[countLotTargetKey(lot)] ?? ""}
    inputDisabled={inputDisabled} reviewDisabled={reviewDisabled} onValue={onValue} onReview={onReview}><p className="mt-xs text-control">{expectation(form.sealedTargets[countLotTargetKey(lot)], lot.packageCount, "bottle")}</p></CountObservationFields></section>;
}
