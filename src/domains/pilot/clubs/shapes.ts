import { z } from "zod";

import { pageMarkSchema } from "@/domains/pilot/page-mark";
import { NAME_FORBIDDEN } from "@/domains/pilot/people/port";
import { hasLoneSurrogate } from "@/domains/pilot/receiving/text-rules";

/** Shapes that both parts of the Clubs port use. Other lanes import `./port`. */

export const id = z.string().regex(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/);
/** Always UTC, always microseconds, as in `people/port.ts`. */
export const at = z.iso.datetime({ precision: 6 });
export const count = z.number().int().min(0).max(1_000_000_000);
export const rowVersion = z.number().int().min(1).max(Number.MAX_SAFE_INTEGER);
/** A few paragraphs. Line breaks (U+000A) are fine. Other control characters and broken text are refused, here and again in the database. */
export const paragraphs = (max: number) => z.string().trim().min(1).max(max)
  .refine((text) => !hasLoneSurrogate(text) && !/[\u0000-\u0009\u000b-\u001f\u007f-\u009f]/.test(text));
export const line = (max: number) => z.string().trim().min(1).max(max).refine((text) => !hasLoneSurrogate(text) && !NAME_FORBIDDEN.test(text));

/** 50 rows a page. `next` is opaque: send it back as `after`. A row that came or went in between makes a page lose or repeat nothing else. */
export const pageOf = <T extends z.ZodType>(row: T) => z.strictObject({ rows: z.array(row).max(50), next: z.string().min(1).max(200).nullable() });
export const pageAfter = pageMarkSchema.optional();

export const clubPlaceSchema = z.enum(["none", "asked", "invited", "member", "organiser"]);

/** One answer for missing, private, hidden and closed. */
export const CLUBS_NOT_FOUND = { status: 404, message: "We can't find that club. It may be private, closed or taken down." } as const;
