import { micros, type ReconciliationInput } from "./contract";
import { afterCutoff, atOrBeforeOpening, compare, inWindow, pouredAfter, type Evidence } from "./evidence";

type Observation = ReconciliationInput["observations"][number];
/** IDs of rows whose presence withholds a candidate. They feed the result. */
export type Cited = Set<string>;

/**
 * A void or refund either recorded wine that left with no sale (negative) or
 * gives back a deducted sale whose wine stayed (positive). The positive side
 * needs such a sale: same package, at least the same ml, at or before the
 * void, not linked at cutoff to an active pour, with one undisputed version,
 * each sale used once across prior and current windows. A sale whose pour came
 * after the count that deducted it, and stands, already explains its own ml
 * there, so it is not used twice.
 *
 * A return in an earlier window was paired as its own cutoff saw the records.
 * That cutoff is not known here, only that it fell between the return and this
 * opening. So an earlier return uses up every sale it could have been paired
 * with at any instant in that span. One sale is used unless a link or an undo
 * in the span changed the answer, or its pour came after the return: a cutoff
 * before that pour passed the sale over, so an older one is used up as well.
 * A sale already given back is never offered twice; at worst, more of a gap
 * stays unexplained. An earlier return with several versions uses up a sale
 * too, on purpose: one of them may be true.
 */
export function pairReturns(evidence: Evidence, cited: Cited): Map<string, string> {
  const { input, window, bySale, undos, revised } = evidence;
  const statuses = input.observations
    .filter(row => row.financialStatus !== "sale" && !afterCutoff(window, row.occurredAt))
    .sort((a, b) => Number(micros(a.occurredAt) - micros(b.occurredAt)) || compare(a.id, b.id));
  const sales = input.observations
    .filter(row => row.financialStatus === "sale" && !afterCutoff(window, row.occurredAt))
    .sort((a, b) => Number(micros(b.occurredAt) - micros(a.occurredAt)) || compare(a.id, b.id));
  const pairs = new Map<string, string>();
  const priorUsed = new Map<string, string>();
  const used = new Set<string>();
  /** The span in which an active linked pour shows that the sale's wine left: from the link until any undo. */
  const poured = (sale: Observation) => {
    const link = bySale.get(sale.id);
    if (!link) return null;
    const undo = undos.get(link.physicalEventId);
    return { from: micros(link.linkedAt), until: undo ? micros(undo.occurredAt) : null };
  };
  for (const status of statuses) {
    const current = inWindow(window, status.occurredAt);
    const statusAt = micros(status.occurredAt);
    let first = current ? window.cutoff : statusAt;
    let last = current ? window.cutoff : window.opening;
    for (const sale of sales) {
      if (sale.packageId !== status.packageId || sale.quantityMl < status.quantityMl
        || micros(sale.occurredAt) > statusAt) continue;
      const span = poured(sale);
      if (span && first >= span.from && (span.until === null || last < span.until)) continue;
      const versions = revised.get(sale.id);
      if (versions || sale.disputed || sale.returnable === false) {
        if (current) for (const id of versions ?? [sale.id]) cited.add(id);
        continue;
      }
      const counted = atOrBeforeOpening(window, sale.occurredAt) ? window.opening : window.cutoff;
      const later = pouredAfter(evidence, sale.id, current ? counted : first);
      if (current && later) {
        for (const id of [sale.id, later.id, later.physicalEventId]) cited.add(id);
        continue;
      }
      if (used.has(sale.id)) {
        if (current) {
          const priorStatusId = priorUsed.get(sale.id);
          if (priorStatusId) cited.add(priorStatusId);
        }
        continue;
      }
      used.add(sale.id);
      if (current) {
        pairs.set(status.id, sale.id);
        break;
      }
      priorUsed.set(sale.id, status.id);
      if (later) continue;
      if (!span) break;
      // Only the instants at which this sale was not free can lead to an older one.
      if (span.from > first) first = span.from;
      if (span.until !== null && span.until <= last) last = span.until - BigInt(1);
      if (first > last) break;
    }
  }
  return pairs;
}
