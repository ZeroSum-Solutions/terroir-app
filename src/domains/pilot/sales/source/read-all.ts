import { salesPageSchema, salesRequestSchema, SalesSourceError, type SalesLine, type SalesRequest, type SalesSource } from "./contract";

export const MAX_SALES_PAGES = 200;

const content = (line: SalesLine) => JSON.stringify([
  line.idOrigin, line.revisionSequence ?? null, line.itemKey, line.itemKeyOrigin, line.itemLabel, line.quantity, line.unit,
  line.status, line.occurredAt, line.unitPrice?.amountMinor ?? null, line.unitPrice?.currency ?? null,
]);

/**
 * Reads every page of a period. A page delivered twice counts once; every revision is kept, in the order received.
 * The read is all or nothing: a bad page, a conflict or a source that never ends throws, so a part is never taken as all.
 */
export async function readAllSales(source: SalesSource, period: Omit<SalesRequest, "cursor">): Promise<SalesLine[]> {
  const request = salesRequestSchema.safeParse({ ...period, cursor: null });
  if (!request.success) throw new SalesSourceError("invalid_request");
  const [from, to] = [Date.parse(request.data.from), Date.parse(request.data.to)];
  const lines = new Map<string, SalesLine>();
  const cursors = new Set<string>();
  let cursor: string | null = null;
  for (let page = 0; page < MAX_SALES_PAGES; page += 1) {
    const parsed = salesPageSchema.safeParse(await source.listSales({ ...request.data, cursor }));
    if (!parsed.success) throw new SalesSourceError("invalid_page");
    for (const line of parsed.data.lines) {
      const at = Date.parse(line.occurredAt);
      if (at < from || at >= to) throw new SalesSourceError("invalid_page");
      const key = JSON.stringify([line.sourceEventId, line.revision]);
      const earlier = lines.get(key);
      if (earlier && content(earlier) !== content(line)) throw new SalesSourceError("conflicting_line");
      if (!earlier) lines.set(key, line);
    }
    cursor = parsed.data.nextCursor;
    if (cursor === null) return [...lines.values()];
    if (cursors.has(cursor)) throw new SalesSourceError("invalid_cursor");
    cursors.add(cursor);
  }
  throw new SalesSourceError("too_many_pages");
}
