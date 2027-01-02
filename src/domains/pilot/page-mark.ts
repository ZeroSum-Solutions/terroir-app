import { z } from "zod";

/**
 * What an answer gives as `next`, sent back in an address for the page after it. It says nothing to a screen. Anybody can write
 * anything there, and the database takes no NUL in a text: it would fail, and the reader would hear "try again" for ever.
 */
export const pageMarkSchema = z.string().min(1).max(200).refine((mark) => !mark.includes("\u0000"));
