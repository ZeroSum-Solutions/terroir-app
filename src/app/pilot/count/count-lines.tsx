import styles from "../service/pilot-flow.module.css";
import { countLotTargetKey, type CountForm } from "@/domains/custody/count-form";
import type { CountLine } from "./count-progress";
import { CountObservationFields, countTails } from "./count-observation-fields";

function wholeTarget(value: string | undefined): number {
  if (value === undefined || !/^[0-9]{1,10}$/.test(value)) throw new Error("invalid_target");
  const parsed = Number(value);
  if (!Number.isSafeInteger(parsed)) throw new Error("invalid_target");
  return parsed;
}
function difference(value: string | undefined, expected: number): string {
  try { return String(wholeTarget(value) - expected); } catch { return "Enter a whole count"; }
}

/** Shortest unique ID tails for every line in the cutoff, so accessible names never repeat. */
export function countFormTails(form: CountForm | null): Map<string, string> {
  if (!form) return new Map<string, string>();
  return countTails([...form.session.bottles.map(bottle => { const row = form.session.display?.bottles.find(item => item.bottleId === bottle.bottleId);
    return { key: `bottle:${bottle.bottleId}`, name: `bottle ${row?.wineName ?? "Physical bottle"} at ${row?.locationLabel ?? "Retained snapshot location"}`, parts: [bottle.bottleId] }; }),
    ...form.session.lots.map(lot => { const row = form.session.display?.lots.find(item => item.lotId === lot.lotId && item.custodyLocationId === lot.custodyLocationId);
      return { key: `lot:${lot.lotId}:${lot.custodyLocationId}`, name: `lot ${row?.wineName ?? "Sealed lot"} at ${row?.locationLabel ?? "Retained snapshot location"}`, parts: [lot.lotId, lot.custodyLocationId] }; })]);
}

type LineProps = {
  form: CountForm; line: CountLine; tail: string; inputDisabled: boolean; reviewDisabled: boolean;
  onValue: (value: string) => void; onReview: (checked: boolean) => void;
};

export function CountBottleLine({ form, line, tail, inputDisabled, reviewDisabled, onValue, onReview }: LineProps) {
  const bottle = form.session.bottles.find(item => item.bottleId === line.id)!;
  const row = form.session.display?.bottles.find((item) => item.bottleId === bottle.bottleId);
  return <section className="rounded-card border border-edge p-md"><p className="text-control">{row?.locationLabel ?? "Retained snapshot location"} · {row?.wineName ?? "Physical bottle"}</p><details className="mt-xs text-control text-grey"><summary>Physical ID <span className={styles.mono}>…{bottle.bottleId.slice(-8)}</span> · version {bottle.stateVersion}</summary><p className={`${styles.mono} break-all`}>{bottle.bottleId}</p></details><CountObservationFields line={line} wine={row?.wineName ?? "Physical bottle"} place={row?.locationLabel ?? "Retained snapshot location"} tail={tail} value={form.openTargets[bottle.bottleId] ?? ""}
    inputDisabled={inputDisabled} reviewDisabled={reviewDisabled} onValue={onValue} onReview={onReview}><p className="mt-xs text-control">Expected {bottle.remainingMl} ml · difference {difference(form.openTargets[bottle.bottleId], bottle.remainingMl)} ml</p></CountObservationFields></section>;
}

export function CountLotLine({ form, line, tail, inputDisabled, reviewDisabled, onValue, onReview }: LineProps) {
  const lot = form.session.lots.find(item => item.lotId === line.id && item.custodyLocationId === line.locationId)!;
  const row = form.session.display?.lots.find((item) => item.lotId === lot.lotId && item.custodyLocationId === lot.custodyLocationId);
  return <section className="rounded-card border border-edge p-md"><p className="text-control">{row?.locationLabel ?? "Retained snapshot location"} · {row?.wineName ?? "Sealed lot"}</p><details className="mt-xs text-control text-grey"><summary>Lot <span className={styles.mono}>…{lot.lotId.slice(-8)}</span> · location <span className={styles.mono}>…{lot.custodyLocationId.slice(-8)}</span> · posting version {lot.postingVersion}</summary><p className={`${styles.mono} break-all`}>Lot {lot.lotId}</p><p className={`${styles.mono} break-all`}>Location {lot.custodyLocationId}</p></details><CountObservationFields line={line} wine={row?.wineName ?? "Sealed lot"} place={row?.locationLabel ?? "Retained snapshot location"} tail={tail} value={form.sealedTargets[countLotTargetKey(lot)] ?? ""}
    inputDisabled={inputDisabled} reviewDisabled={reviewDisabled} onValue={onValue} onReview={onReview}><p className="mt-xs text-control">Expected {lot.packageCount} {lot.packageCount === 1 ? "package" : "packages"} · difference {difference(form.sealedTargets[countLotTargetKey(lot)], lot.packageCount)} {Math.abs(Number(difference(form.sealedTargets[countLotTargetKey(lot)], lot.packageCount))) === 1 ? "package" : "packages"}</p></CountObservationFields></section>;
}
