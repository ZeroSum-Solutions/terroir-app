import { z } from "zod";

/** The fixed card catalogue. Cards hold ids by reference; the renderer reads values from the store. */
export const cardSourceSchema = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("stock"), at: z.number() }),
  z.strictObject({ kind: z.literal("suggested"), why: z.string().min(1) }),
  z.strictObject({ kind: z.literal("rule"), why: z.string().min(1) }),
]);
export type CardSource = z.infer<typeof cardSourceSchema>;

export const sentencePartSchema = z.union([
  z.strictObject({ text: z.string() }),
  z.strictObject({ label: z.string().min(1), targetCardId: z.string().min(1) }),
]);
export type SentencePart = z.infer<typeof sentencePartSchema>;

const base = { id: z.string().min(1), source: cardSourceSchema };
const id = z.string().min(1);

export const cardSchema = z.discriminatedUnion("kind", [
  z.strictObject({ ...base, kind: z.literal("brief"), sentence: z.array(sentencePartSchema).min(1) }),
  z.strictObject({ ...base, kind: z.literal("location"), wineId: id, litSlotId: id.nullable() }),
  z.strictObject({ ...base, kind: z.literal("open-bottle"), bottleId: id }),
  z.strictObject({ ...base, kind: z.literal("stock-rows"), wineIds: z.array(id).min(1).max(5) }),
  z.strictObject({ ...base, kind: z.literal("count-progress"), placeId: id, shelfId: id }),
  z.strictObject({ ...base, kind: z.literal("drink-soon"), bottleIds: z.array(id).min(1).max(3) }),
  z.strictObject({ ...base, kind: z.literal("pick"), bottleId: id, reason: z.string().min(1), alternativeBottleId: id.nullable() }),
  z.strictObject({ ...base, kind: z.literal("note"), text: z.string().min(1).max(280) }),
  z.strictObject({ ...base, kind: z.literal("unavailable"), reason: z.string().min(1) }),
  z.strictObject({ ...base, kind: z.literal("receive.commit"), deliveryId: id }),
  // A pour names the bottle. An open names the lot and place, because the bottle does not exist yet.
  z.strictObject({ ...base, kind: z.literal("service.record"), action: z.enum(["open", "pour"]),
    bottleId: id.nullable(), lotId: id.nullable(), placeId: id.nullable(),
    ml: z.number().int().min(0), expectedVersion: z.number().int().min(0) })
    .refine((card) => card.action === "pour" ? card.bottleId !== null : card.lotId !== null && card.placeId !== null,
      { message: "A pour needs bottleId; an open needs lotId and placeId" }),
]);

export type Card = z.infer<typeof cardSchema>;
export type CardKind = Card["kind"];
export type CardOf<K extends CardKind> = Extract<Card, { kind: K }>;

const PROPOSALS = new Set<CardKind>(["receive.commit", "service.record"]);
export function isProposal(card: Card): card is CardOf<"receive.commit" | "service.record"> {
  return PROPOSALS.has(card.kind);
}

/** Throws on a card outside the catalogue; composed regions only render parsed cards. */
export function parseCard(value: unknown): Card {
  return cardSchema.parse(value);
}
export const isFact = (part: SentencePart): part is Extract<SentencePart, { label: string }> => "label" in part;
