import {z} from "zod";
/** PostgreSQL char_length counts codepoints; UTF16 string.length does not. */
export const placeNameLength=z.string().min(1).max(400).refine(value=>Array.from(value).length<=200);
export const canonicalPlaceName=placeNameLength.refine(value=>value===value.trim()&&!/[\u0000-\u001f\u007f-\u009f]/.test(value));
