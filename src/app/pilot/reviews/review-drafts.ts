import { z } from "zod";

import { audienceSchema, type Audience } from "@/domains/pilot/people/port";
import { halfStarsSchema, REVIEW_NOTE_MAX, type OwnReview } from "@/domains/pilot/reviews/port";
import type { PickedWine } from "@/domains/pilot/wines/port";

import { readDraft, saveDraft } from "../setup/setup-api";
import { tidyNote } from "./reviews-api";

export type ShownReview = Extract<OwnReview, { state: "shown" }>;
/** What stands in the form. Nothing is chosen for a person who writes about this vintage for the first time. */
export type Draft = { halfStars: number | null; note: string; audience: Audience | null };
export const draftOf = (saved: ShownReview | null): Draft => ({ halfStars: saved?.halfStars ?? null, note: saved?.note ?? "", audience: saved?.audience ?? null });
export const isSameDraft = (one: Draft, other: Draft) => one.halfStars === other.halfStars && one.audience === other.audience && tidyNote(one.note) === tidyNote(other.note);

/** The saved version that a person saw while they typed: null when there was none. */
type Base = { reviewId: string; version: number } | null;
export const baseOf = (saved: ShownReview | null): Base => saved && { reviewId: saved.reviewId, version: saved.version };
const isSameBase = (one: Base, other: Base) => one?.reviewId === other?.reviewId && one?.version === other?.version;

/**
 * What was typed about one vintage and not saved. This tab keeps it for this account, like the other pilot forms, and signing out
 * clears it. It holds the version it was typed over, so that an old draft never replaces a newer review unseen.
 */
const keptSchema = z.object({
  base: z.object({ reviewId: z.string(), version: z.number() }).nullable(), halfStars: halfStarsSchema.nullable(), note: z.string().max(REVIEW_NOTE_MAX), audience: audienceSchema.nullable(),
});
const slotOf = ({ wineId, editionId }: PickedWine) => `review:${wineId}:${editionId ?? ""}`;

/** Null when nothing is kept, or nothing that differs from the saved review. `moved`: the saved one changed after this was typed. */
export function keptDraft(accountId: string, wine: PickedWine, saved: ShownReview | null): { draft: Draft; moved: boolean } | null {
  const text = readDraft(accountId, slotOf(wine));
  if (text === null) return null;
  try {
    const { base, ...draft } = keptSchema.parse(JSON.parse(text));
    return isSameDraft(draft, draftOf(saved)) ? null : { draft, moved: !isSameBase(base, baseOf(saved)) };
  } catch {
    return null;
  }
}

export function keepDraft(accountId: string, wine: PickedWine, draft: Draft, saved: ShownReview | null): void {
  saveDraft(accountId, slotOf(wine), isSameDraft(draft, draftOf(saved)) ? null : JSON.stringify({ base: baseOf(saved), ...draft }));
}
export const dropDraft = (accountId: string, wine: PickedWine) => saveDraft(accountId, slotOf(wine), null);
