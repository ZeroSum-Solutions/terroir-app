import { z } from "zod";

import { custodyId, custodyScopeSchema } from "@/domains/custody/contract";

/*
 * Advice shown on Today. It is computed when Today is read and never stored, so there is nothing
 * to dismiss and nothing to clean up. Advice changes no stock: a card only names what was
 * measured, says when, and links to the screen where a person can act.
 */

/** Order here is the order on screen. */
export const BRIEF_KINDS = ["variance", "open_too_long", "count_overdue"] as const;
export const briefKindSchema = z.enum(BRIEF_KINDS);
export type BriefKind = z.infer<typeof briefKindSchema>;

/** At most this many rows on one card. The card says so when there are more. */
export const BRIEF_EVIDENCE_LIMIT = 5;

const instant = z.string().datetime({ offset: true });

export const briefEvidenceSchema = z.strictObject({
  subjectId: custodyId,
  label: z.string().min(1).max(1_000),
  detail: z.string().min(1).max(400),
  /** The time of this one measurement and the word that goes in front of it. */
  at: z.strictObject({ label: z.enum(["Counted", "Opened", "Checked"]), time: instant }),
});
export type BriefEvidence = z.infer<typeof briefEvidenceSchema>;

export const briefCardSchema = z.strictObject({
  /**
   * Kind, subject and a fingerprint of the evidence: the same data always gives the same key. The
   * key names the situation, not its size: pouring from an old bottle, or a delivery to a venue that
   * was never counted, keeps the key. Whatever is built to dismiss a card has to allow for that.
   */
  key: z.string().min(1).max(300),
  kind: briefKindSchema,
  title: z.string().min(1).max(200),
  detail: z.string().min(1).max(600),
  evidence: z.array(briefEvidenceSchema).min(1).max(BRIEF_EVIDENCE_LIMIT),
  observedAt: instant,
  action: z.strictObject({ label: z.string().min(1).max(60), path: z.enum(["/pilot/count", "/pilot/service"]) }),
});
export type BriefCard = z.infer<typeof briefCardSchema>;

/**
 * "ready": read, whether or not it gave a card. "inconclusive": read, but what it found supports
 * no answer either way, and reading again will not change that. "unavailable": the read failed, which is not the
 * same as having nothing to say. "not_permitted": this person's role does not include it, so it was never read.
 */
export const briefSourceSchema = z.enum(["ready", "inconclusive", "unavailable", "not_permitted"]);
export type BriefSourceState = z.infer<typeof briefSourceSchema>;

export const briefSchema = z.strictObject({
  asOf: instant,
  sources: z.strictObject({ variance: briefSourceSchema, open_too_long: briefSourceSchema, count_overdue: briefSourceSchema }),
  /** How many wines, counted or not yet counted, could not be compared beside those that could. Left out when there are none, so silence is a whole answer. */
  winesNotCompared: z.number().int().min(1).optional(),
  /**
   * What the comparison may have left out and cannot put a number on. "wines": it could not read back far enough, so
   * wines may be missing. "delivery": a delivery came after a wine's last count, so only the stock before it was compared.
   */
  comparisonLeftOut: z.array(z.enum(["wines", "delivery"])).min(1).max(2).optional(),
  cards: z.array(briefCardSchema).max(BRIEF_KINDS.length),
}).refine((brief) => ((brief.winesNotCompared === undefined && brief.comparisonLeftOut === undefined) || brief.sources.variance === "ready")
  && brief.cards.every((card) => brief.sources[card.kind] === "ready")
  && new Set(brief.cards.map((card) => card.kind)).size === brief.cards.length);
export type Brief = z.infer<typeof briefSchema>;

export const briefResponseSchema = z.strictObject({ actorUserId: custodyId, scope: custodyScopeSchema, brief: briefSchema });
export type BriefResponse = z.infer<typeof briefResponseSchema>;
