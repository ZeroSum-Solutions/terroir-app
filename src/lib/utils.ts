import { clsx, type ClassValue } from "clsx";
import { extendTailwindMerge } from "tailwind-merge";

/** The names for spaces in `globals.css`. */
const SPACES = ["3xs", "2xs", "xs", "sm", "md", "lg", "xl", "2xl", "3xl"];

/**
 * Without these names both "mt-xs" and a later "mt-0" stay, and the style sheet decides which one counts.
 * It knows them for the space above only. Some places set another space twice and rely on the style sheet,
 * such as the filter in the stock list, which keeps the room for its arrow. Look at those before you add a side.
 */
const merge = extendTailwindMerge({ extend: { classGroups: { mt: [{ mt: SPACES }] } } });

export function cn(...inputs: ClassValue[]) {
  return merge(clsx(inputs));
}
