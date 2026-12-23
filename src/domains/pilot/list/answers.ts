import type { SavedPrices, SetPricesRequest } from "@/domains/pilot/pricing/contract";
import type { WineLine } from "@/domains/setup/onboarding-contract";
import type { ListChange, ListChangeAnswer, ListedWine } from "./contract";

/** Case and spacing are not part of a wine's name: the same rule as the database's list_internal.name_key (0184), letter for letter. */
export const nameKey = (text: string) => text.replace(/\s+/g, " ").trim().toLowerCase().replaceAll("\u03c2", "\u03c3").replaceAll("i\u0307", "i");

/** Whether a typed bottle is this wine: the identity rule of 0175, in one place for the page and the route. */
export function sameWine(line: WineLine, wine: ListedWine): boolean {
  return wine.packageKind === "bottle" && wine.volumeMl === line.volumeMl && wine.vintageKind === line.vintageKind
    && wine.vintageYear === (line.vintageYear ?? null) && nameKey(wine.producer) === nameKey(line.producer) && nameKey(wine.wine) === nameKey(line.wine);
}

type Asked = { accountId: string; businessId: string; venueId: string };
/** An answer for another person or venue is never shown or acted on. */
export const answersFor = (asked: Asked, answer: Asked): boolean =>
  answer.accountId === asked.accountId && answer.businessId === asked.businessId && answer.venueId === asked.venueId;

/**
 * Whether an answer is the answer to exactly this change. `packageId` is the wine the change was made on. Someone may
 * have listed the corrected wine meanwhile, so "already_listed" also settles a change confirmed for a new wine.
 */
export function changeAnswered(change: ListChange, packageId: string, answer: ListChangeAnswer): boolean {
  if (!answersFor(change, answer) || answer.kind !== change.action) return false;
  if (change.action === "remove") return answer.approvalId === change.approvalId && answer.wine.packageId === packageId;
  if (change.action === "put_back") return answer.approvalId !== change.approvalId && answer.wine.packageId === packageId;
  return answer.kind === "replace" && answer.replaced.packageId === packageId && answer.approvalId !== change.approvalId && sameWine(change.wine, answer.wine)
    && (change.target.state !== "listed" || answer.approvalId === change.target.approvalId);
}

/** Whether every line of a price save was answered, in order. `packageIds` are the wines of the lines. */
export function pricesAnswered(request: SetPricesRequest, packageIds: readonly string[], answer: SavedPrices): boolean {
  return answersFor(request, answer) && answer.currency === request.currency
    && answer.lines.length === request.lines.length && packageIds.length === request.lines.length
    && request.lines.every((line, index) => {
      const saved = answer.lines[index];
      return saved.packageId === packageIds[index] && saved.serving === line.serving && saved.pourMl === line.pourMl
        && (saved.outcome === "unchanged" ? line.startsAt === null && saved.priceId === line.expectedPriceId : saved.priceId !== line.expectedPriceId);
    });
}
