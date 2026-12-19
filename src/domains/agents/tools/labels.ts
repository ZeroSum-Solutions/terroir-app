import type { VintageKind } from "./ports";

type Named = { producerName: string; wineName: string; vintageKind: VintageKind; vintageYear: number | null; volumeMl: number };

/** "Producer · Wine · 2019 · 750 ml", the same reading as the pilot screens. */
export function wineLabel(identity: Named): string {
  const vintage = identity.vintageKind === "year" && identity.vintageYear !== null ? String(identity.vintageYear)
    : identity.vintageKind === "non_vintage" ? "NV" : "vintage unknown";
  return [identity.producerName, identity.wineName, vintage, `${identity.volumeMl} ml`]
    .filter((part) => part.length > 0).join(" · ");
}

const LABEL_MAX = 500;

/** One evidence reference, its label clipped to the contract's limit so a long name never fails the output check. */
export function evidenceRef(kind: string, id: string, label: string, asOf: string) {
  return { kind, id, label: label.length > LABEL_MAX ? `${label.slice(0, LABEL_MAX - 1)}…` : label, asOf };
}
