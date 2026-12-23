import { hashCanonicalPayload } from "@/domains/pilot/receiving/canonical-json";
import { compareOpenings, daysOpen, OPEN_BOTTLE_CHECK_DAYS, openBottleState } from "@/domains/custody/open-bottle-age";
import { BRIEF_EVIDENCE_LIMIT, type BriefCard, type BriefKind } from "./contract";

/*
 * One rule per kind of card. A rule is pure: the same input gives the same card, in the same order,
 * with the same key. It returns null when there is no evidence, so a missing measurement never
 * reads as a zero. Keys carry no clock: age and the time of reading are left out of them.
 */

/** Gaps smaller than this are pouring and reading noise, not something to look into. */
export const VARIANCE_MIN_ML = 50;
/** A venue is asked to count again once its last saved count is older than this. */
export const COUNT_OVERDUE_DAYS = 7;

const DAY_MS = 86_400_000;
const ml = (value: number) => `${value.toLocaleString("en-US")} ml`;
const plural = (count: number, one: string, many: string) => `${count.toLocaleString("en-US")} ${count === 1 ? one : many}`;
const keyOf = (kind: BriefKind, subjectId: string, fingerprint: string) => `${kind}:${subjectId}:${fingerprint}`;
const byText = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
const shown = (total: number, words: string) => (total > BRIEF_EVIDENCE_LIMIT ? ` Showing the ${BRIEF_EVIDENCE_LIMIT} ${words}.` : "");

export type VarianceInput = {
  venueId: string;
  cutoff: string;
  /** Null when the comparison did not run, which is no evidence. */
  inputSha256: string | null;
  /** Only wines whose comparison is available. `unexplainedMl` is counted minus explained. */
  gaps: readonly { packageId: string; label: string; countedMl: number; unexplainedMl: number; countedAt: string }[];
};

export function varianceCard(input: VarianceInput): BriefCard | null {
  if (input.inputSha256 === null) return null;
  const gaps = input.gaps.filter((gap) => Math.abs(gap.unexplainedMl) >= VARIANCE_MIN_ML)
    .sort((a, b) => Math.abs(b.unexplainedMl) - Math.abs(a.unexplainedMl) || byText(a.packageId, b.packageId));
  if (gaps.length === 0) return null;
  return {
    key: keyOf("variance", input.venueId, `${input.cutoff}.${input.inputSha256}`),
    kind: "variance",
    title: gaps.length === 1 ? "1 counted wine doesn't match the records" : `${gaps.length} count results don't match the records`,
    detail: `The count differs from recorded deliveries, pours, waste and sales by ${ml(VARIANCE_MIN_ML)} or more. Sales that aren't matched to a wine can't be included.${shown(gaps.length, "largest")}`,
    evidence: gaps.slice(0, BRIEF_EVIDENCE_LIMIT).map((gap) => ({
      subjectId: gap.packageId,
      label: gap.label,
      detail: `Counted ${ml(gap.countedMl)}, ${ml(Math.abs(gap.unexplainedMl))} ${gap.unexplainedMl < 0 ? "less" : "more"} than records explain`,
      at: { label: "Counted" as const, time: gap.countedAt },
    })),
    observedAt: input.cutoff,
    action: { label: "Count again", path: "/pilot/count" },
  };
}

export type OpenTooLongInput = {
  venueId: string;
  observedAt: string;
  bottles: readonly { bottleId: string; label: string; place: string; remainingMl: number; openedAt: string | null }[];
};

export function openTooLongCard(input: OpenTooLongInput, now: Date): BriefCard | null {
  const old = input.bottles
    .flatMap((bottle) => (bottle.openedAt !== null && bottle.remainingMl > 0 && openBottleState(bottle.openedAt, now) === "check"
      ? [{ ...bottle, openedAt: bottle.openedAt }] : []))
    .sort(compareOpenings);
  if (old.length === 0) return null;
  return {
    key: keyOf("open_too_long", input.venueId, hashCanonicalPayload(old.map(({ bottleId, openedAt }) => [bottleId, openedAt]))),
    kind: "open_too_long",
    title: `${plural(old.length, "bottle", "bottles")} open for ${OPEN_BOTTLE_CHECK_DAYS} days or more`,
    detail: `Check before pouring.${shown(old.length, "open longest")}`,
    evidence: old.slice(0, BRIEF_EVIDENCE_LIMIT).map((bottle) => ({
      subjectId: bottle.bottleId,
      label: bottle.label,
      detail: `${bottle.place} · open ${plural(daysOpen(bottle.openedAt, now), "day", "days")} · ${ml(bottle.remainingMl)} left`,
      at: { label: "Opened" as const, time: bottle.openedAt },
    })),
    observedAt: input.observedAt,
    action: { label: "Open Service", path: "/pilot/service" },
  };
}

export type CountOverdueInput = {
  venueId: string;
  lastCount: { sessionId: string; countedAt: string } | null;
  /** Needed only when the venue has never been counted. */
  stock: { sealedBottles: number; openBottles: number; observedAt: string } | null;
};

export function countOverdueCard(input: CountOverdueInput, now: Date): BriefCard | null {
  const action = { label: "Start a count", path: "/pilot/count" } as const;
  if (input.lastCount) {
    const { sessionId, countedAt } = input.lastCount;
    const age = now.getTime() - Date.parse(countedAt);
    if (age <= COUNT_OVERDUE_DAYS * DAY_MS) return null;
    return {
      key: keyOf("count_overdue", input.venueId, sessionId),
      kind: "count_overdue",
      title: `Last count was ${plural(Math.floor(age / DAY_MS), "day", "days")} ago`,
      detail: `Counting at least every ${COUNT_OVERDUE_DAYS} days keeps the stock list close to what is on the shelf.`,
      evidence: [{ subjectId: sessionId, label: "Last saved count", detail: "The newest count saved at this venue", at: { label: "Counted", time: countedAt } }],
      observedAt: now.toISOString(),
      action,
    };
  }
  const { stock } = input;
  if (!stock || stock.sealedBottles + stock.openBottles === 0) return null;
  // Cans, kegs and bags are in these numbers too, so the words don't call them all bottles.
  const parts = [
    ...(stock.sealedBottles > 0 ? [`${stock.sealedBottles.toLocaleString("en-US")} sealed`] : []),
    ...(stock.openBottles > 0 ? [`${stock.openBottles.toLocaleString("en-US")} open`] : []),
  ];
  return {
    key: keyOf("count_overdue", input.venueId, "never"),
    kind: "count_overdue",
    title: "This stock has never been counted",
    detail: "No count has been saved at this venue, so the stock list rests on deliveries and pours alone.",
    evidence: [{ subjectId: input.venueId, label: "Stock on record", detail: parts.join(" and "), at: { label: "Checked", time: stock.observedAt } }],
    observedAt: stock.observedAt,
    action,
  };
}
