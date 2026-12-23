import type { AddWinesResult } from "@/domains/setup/onboarding-contract";
import { readDeliveryList, type NamedColumns } from "@/domains/pilot/receiving/delivery-import";
import type { DeliveryDraft, DeliveryRow } from "@/domains/pilot/receiving/delivery-review";
import { normalizeIdentityText } from "@/domains/pilot/receiving/lookup";
import type { LookupCandidateView, LookupResultView } from "../receiving-api";

/** The longest search the lookup route takes. */
const MAX_QUERY = 200;

/** What the delivery or the search says about a wine that is not on the wine list. */
export type MissingWineFacts = {
  /** The supplier's or the person's own words. */
  words: string;
  /** Only when the list has the producer and the wine in columns of their own. */
  named: NamedColumns | null;
  /** The row of a pasted list this came from. A single receipt has no row number the person could know. */
  row: Pick<DeliveryRow, "sourceRow" | "planned" | "sourceRef"> | null;
  /** The row says another wine came instead, so its words name the wine that did not come. */
  substituted: boolean;
  /** Wines like it are offered, so it is missing only if none of them is right. */
  offered: boolean;
};

export type AddedWine = AddWinesResult["wines"][number];

/** The producer and wine columns of each row of a pasted list, by row number. */
export function namedColumns(draft: DeliveryDraft | null): ReadonlyMap<number, NamedColumns> {
  if (draft?.kind !== "csv") return new Map();
  return new Map(readDeliveryList(draft.sourceText).rows.flatMap((row) => row.named ? [[row.sourceRow, row.named] as const] : []));
}

export function factsOf(row: DeliveryRow, named: ReadonlyMap<number, NamedColumns>, offered: boolean): MissingWineFacts {
  const substituted = row.disposition === "substitution";
  return { words: row.sourceProduct || row.product, named: substituted ? null : named.get(row.sourceRow) ?? null, row, substituted, offered };
}

/** The search that finds this wine by its full identity, shortened in the names only when it would be too long to send. */
export function queryFor(wine: Pick<AddedWine, "producer" | "wine" | "vintageKind" | "vintageYear" | "volumeMl">): string {
  const vintage = wine.vintageKind === "year" ? String(wine.vintageYear) : wine.vintageKind === "non_vintage" ? "nv" : "unknown";
  const end = `${vintage} ${wine.volumeMl} ml`;
  return `${normalizeIdentityText(`${wine.producer} ${wine.wine}`).slice(0, MAX_QUERY - end.length - 1)} ${end}`.trim();
}

/** The wine with the approval the server just named, and no other. A wine the catalog has twice can't be received. */
export function pickAdded(result: LookupResultView, wine: AddedWine): LookupCandidateView | "twice" | null {
  if (result.kind === "not_found") return null;
  const found = (result.kind === "exact" ? [result.candidate] : result.candidates).find((item) => item.approvalId === wine.approvalId && item.packageId === wine.packageId);
  if (result.kind === "ambiguous" && result.reason === "duplicate_identity") return "twice";
  return found ?? null;
}

/** A note the person can send an owner themselves. Terroir sends nothing. */
export function noteForOwner(facts: MissingWineFacts, venueName: string): string {
  const { row } = facts;
  return [
    facts.substituted ? `A wine came at ${venueName} that may not be on the wine list.` : `This wine ${facts.offered ? "may not be" : "is not"} on the wine list at ${venueName}.`,
    facts.substituted ? `It came instead of: ${facts.words}` : `Wine: ${facts.words}`,
    row ? `Delivery row: ${row.sourceRow}` : null,
    row?.planned ? `Ordered: ${row.planned}` : null,
    row?.sourceRef.trim() ? `Invoice or delivery note: ${row.sourceRef.trim()}` : null,
    "An owner can add it in Terroir under Set up. Then it can be received.",
  ].filter((line) => line !== null).join("\n");
}
