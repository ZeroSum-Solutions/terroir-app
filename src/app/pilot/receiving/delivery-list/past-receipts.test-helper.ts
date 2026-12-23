import { id } from "@/domains/custody/fixtures.test-helper";
import type { ReceiptHistoryRow } from "@/domains/pilot/receiving/history";
import { encodeHistoryCursor, HISTORY_PAGE_RECEIPTS, parseHistoryRequest, receiptHistoryPageSchema } from "@/domains/pilot/receiving/history-page";
import type { ReceivingScope } from "@/domains/pilot/receiving/review-draft";

/** One-wine receipts, oldest first. They share one received time, so the receipt id decides the order, as in the database. */
export type Past = { packageId: string; sourceRef: string; reversed?: boolean };

/** One page of `past`, by the real contract: the address is read as the route reads it, and wines, cursor and page size are applied. */
export function answerHistory(url: string, scope: ReceivingScope, past: readonly Past[]): Response {
  const { actorUserId, businessId, venueId } = scope, request = parseHistoryRequest(new URL(url, "http://localhost").searchParams, scope);
  if ("refused" in request) return Response.json({ message: request.refused }, { status: 400 });
  const { filter: { packageIds }, after } = request;
  const rows = past.map((item, index): ReceiptHistoryRow => ({ receiptId: id(8000 + index), businessId, venueId, sourceRef: item.sourceRef, receivedAt: "2025-03-03T10:00:00Z", correctsReceiptId: null,
    packageId: item.packageId, packageCount: 6, packageVolumeMl: 750, producerName: "Example Estate", wineName: "Wine", vintageKind: "year", vintageYear: 2019,
    reversed: item.reversed ?? false, reversedAt: item.reversed ? "2025-03-04T10:00:00Z" : null, correctionEventId: item.reversed ? id(9000 + index) : null })).reverse()
    .filter((row) => (!packageIds.length || packageIds.includes(row.packageId)) && (!after || row.receiptId < after.receiptId));
  const page = rows.slice(0, HISTORY_PAGE_RECEIPTS), last = page.at(-1);
  return Response.json(receiptHistoryPageSchema.parse({ scope: { actorUserId, businessId, venueId }, permissions: { canReceive: true, canCorrect: true, canReplace: true }, rows: page, replacements: [],
    nextCursor: last && rows.length > page.length ? encodeHistoryCursor(scope, last) : null }));
}
