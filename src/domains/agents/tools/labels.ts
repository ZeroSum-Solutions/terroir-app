import type { VintageKind } from "./ports";

type Named = { producerName: string; wineName: string; vintageKind: VintageKind; vintageYear: number | null; volumeMl: number };

/*
 * User-authored text in labels. Producer and wine names come from approved
 * catalog identities, and place names are the venue's own place names; every
 * actor with `can_view_catalog` already sees them on the stock and receiving
 * screens, so tools show them as they are. A receipt's `sourceRef` is different:
 * it is typed per delivery, often an invoice reference that can carry a price,
 * so it is shown only when the actor may see cost (see `receiptName`).
 */

function vintageOf(identity: Pick<Named, "vintageKind" | "vintageYear">): string {
  return identity.vintageKind === "year" && identity.vintageYear !== null ? String(identity.vintageYear)
    : identity.vintageKind === "non_vintage" ? "NV" : "vintage unknown";
}

/** "Producer · Wine · 2019 · 750 ml", the same reading as the pilot screens. */
export function wineLabel(identity: Named): string {
  return [identity.producerName, identity.wineName, vintageOf(identity), `${identity.volumeMl} ml`]
    .filter((part) => part.length > 0).join(" · ");
}

/**
 * A wine's name across its packages: producer and wine, plus the vintage only
 * when every package shares it. Null when there are no packages.
 */
export function wineTitle(identities: readonly Named[]): string | null {
  const first = identities[0];
  if (!first) return null;
  const vintages = new Set(identities.map(vintageOf));
  return [first.producerName, first.wineName, ...(vintages.size === 1 ? [vintageOf(first)] : [])]
    .filter((part) => part.length > 0).join(" · ");
}

/** How a receipt is named to the model: its typed reference only when cost is visible. */
export function receiptName(receipt: { sourceRef: string; receivedAt: string }, canSeeCost: boolean): string {
  return canSeeCost ? `Receipt ${receipt.sourceRef}` : `Receipt received ${receipt.receivedAt.slice(0, 10)}`;
}

const LABEL_MAX = 500;

/** One evidence reference, its label clipped to the contract's limit so a long name never fails the output check. */
export function evidenceRef(kind: string, id: string, label: string, asOf: string) {
  return { kind, id, label: label.length > LABEL_MAX ? `${label.slice(0, LABEL_MAX - 1)}…` : label, asOf };
}
