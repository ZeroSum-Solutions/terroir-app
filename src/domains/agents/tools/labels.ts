import type { VintageKind } from "./ports";

type Named = { producerName: string; wineName: string; vintageKind: VintageKind; vintageYear: number | null; volumeMl: number };

/*
 * User-authored text in labels. Producer, wine and place names are UNTRUSTED
 * display text: people type them, and they can hold anything, including words
 * shaped like instructions. They are catalog-visible by design: producer and
 * wine names come from approved catalog identities and place names are the
 * venue's own, which every actor with `can_view_catalog` already sees on the
 * stock and receiving screens, so tools return them as data, as they are. They
 * go only into result data and evidence labels, never into a tool description,
 * a schema description or any instruction text; descriptions are fixed strings.
 * A receipt's `sourceRef` is different: it is typed per delivery, often an
 * invoice reference that can carry a price, so it is shown only when the actor
 * may see cost (see `receiptName`).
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
 * when every package shares it AND `complete` says every package was read. A
 * package left out of a cut read could have another vintage, so a cut read
 * never names one. Null when there are no packages.
 */
export function wineTitle(identities: readonly Named[], complete: boolean): string | null {
  const first = identities[0];
  if (!first) return null;
  const vintages = new Set(identities.map(vintageOf));
  return [first.producerName, first.wineName, ...(complete && vintages.size === 1 ? [vintageOf(first)] : [])]
    .filter((part) => part.length > 0).join(" · ");
}

/** The first 8 hex digits of an id: enough to tell two records with the same words apart. */
export const shortId = (id: string) => id.slice(0, 8).toLowerCase();

/** A receipt's received date as a UTC calendar date, whatever offset the stored time carries. */
export function utcDate(time: string): string {
  const at = new Date(time);
  return Number.isNaN(at.getTime()) ? "date unknown" : `${at.toISOString().slice(0, 10)} UTC`;
}

/**
 * How a receipt is named to the model: its typed reference only when cost is
 * visible, otherwise its received date (in UTC: no venue timezone is applied).
 * Both end with the receipt id's first 8 hex digits, so two receipts with one
 * reference or one date stay apart.
 */
export function receiptName(receipt: { receiptId: string; sourceRef: string; receivedAt: string }, canSeeCost: boolean): string {
  const short = shortId(receipt.receiptId);
  return canSeeCost ? `Receipt ${receipt.sourceRef} · ${short}` : `Receipt received ${utcDate(receipt.receivedAt)} · ${short}`;
}

const LABEL_MAX = 500;

/**
 * One evidence reference, its label clipped to the contract's limit so a long
 * name never fails the output check. A clip cuts the end, so every label puts
 * its qualifier ("No stock at active places", "sealed", "open", "received")
 * before any name; a clip never splits a surrogate pair.
 */
export function evidenceRef(kind: string, id: string, label: string, asOf: string) {
  if (label.length <= LABEL_MAX) return { kind, id, label, asOf };
  let end = LABEL_MAX - 1;
  const last = label.charCodeAt(end - 1);
  if (last >= 0xd800 && last <= 0xdbff) end -= 1;
  return { kind, id, label: `${label.slice(0, end)}…`, asOf };
}
