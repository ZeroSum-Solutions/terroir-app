import type { PosPeriod } from "./contract";

/**
 * Neighbouring periods share these hours, so a sale and its pour on either side of a cut-off are on screen
 * together in one of them. It stays under the shortest period (one day), so each step still goes back.
 */
export const POS_OVERLAP_HOURS = 12;

export const POS_TOO_LARGE_MESSAGE = "This venue has more records than this screen can load at once, so sales can’t be shown. Trying again won’t help. Your records are kept and stock is not affected.";

/** The end of the next older period. */
export const olderPosUntil = (period: Pick<PosPeriod, "from">) => new Date(Date.parse(period.from) + POS_OVERLAP_HOURS * 3_600_000).toISOString();
