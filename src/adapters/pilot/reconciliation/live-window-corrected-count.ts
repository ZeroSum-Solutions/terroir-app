import { z } from "zod";

import type { PhysicalEventRow } from "./live-window-schemas";

const packages = z.object({ packageCount: z.number() });

/**
 * True for the record that sets a delivery's count aside or carries it over to the receipt that
 * replaced it. It says what was counted earlier. Nobody counted anything at that moment.
 */
export const isCorrectionCount = (row: PhysicalEventRow, countOperations: ReadonlySet<string>) =>
  row.event_kind === "sealed_count" && !countOperations.has(row.operation_id);

/** False only when the record clearly states the same number before and after. */
export function changesCount(row: PhysicalEventRow): boolean {
  const before = packages.safeParse(row.before_state), after = packages.safeParse(row.after_state);
  return !before.success || !after.success || before.data.packageCount !== after.data.packageCount;
}
