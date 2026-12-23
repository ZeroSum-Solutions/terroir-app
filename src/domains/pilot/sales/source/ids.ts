import { posImportSha256 } from "@/domains/pilot/pos/import-csv";
import type { SalesLine } from "./contract";

const escapePart = (value: string) => value.replace(/[%/#]/g, (char) => ({ "%": "%25", "/": "%2F", "#": "%23" })[char] ?? char);

/** Joins the parts of a till's own id, so check "1/2" line "3" and check "1" line "2/3" stay different. */
export function sourceLineId(...parts: string[]): string {
  return parts.map(escapePart).join("/");
}

/** The fields a derived id is made from: everything the person mapped, already normalized. */
export type DerivedIdFields = Omit<SalesLine, "sourceEventId" | "idOrigin" | "revision" | "revisionSequence"> & { check: string | null };

/**
 * Gives each line without a till id a stable one: a digest of its own content, plus its number among identical lines.
 * The number counts identical lines only, so adding or removing other rows does not change it. A line whose content
 * changes gets a new id: a file without ids cannot say that one line corrects another.
 *
 * The number starts again in each file. So the same derived id in a different file can be the same sale exported again
 * or a second, identical sale: whoever stores these must ask a person about it and never drop it silently.
 */
export async function derivedLineIds(lines: readonly DerivedIdFields[]): Promise<string[]> {
  const digests = await Promise.all(lines.map((line) => posImportSha256(JSON.stringify([
    line.check, line.itemKey, line.itemKeyOrigin, line.itemLabel, line.quantity, line.unit, line.status, line.occurredAt,
    line.unitPrice?.amountMinor ?? null, line.unitPrice?.currency ?? null,
  ]))));
  const seen = new Map<string, number>();
  return digests.map((digest) => {
    const occurrence = (seen.get(digest) ?? 0) + 1;
    seen.set(digest, occurrence);
    return `derived-v1-${digest}-${occurrence}`;
  });
}
