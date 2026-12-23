/** The guest page answers "not found" to anything shorter. */
export const SLUG_MIN = 3;
const SLUG_MAX = 50;

/** Why a list can't be published under this slug, in words, or null. The slug is trimmed and in lower case already. */
export function slugProblem(slug: string): string | null {
  if (!slug) return "Slug must not be empty.";
  if (!/^[a-z0-9]+(-[a-z0-9]+)*$/.test(slug)) return "Slug must contain only lowercase letters, numbers, and hyphens.";
  if (slug.length < SLUG_MIN) return `Slug must be at least ${SLUG_MIN} characters.`;
  if (slug.length > SLUG_MAX) return `Slug must be ${SLUG_MAX} characters or fewer.`;
  return null;
}

/**
 * Where guests read a published list, or null when they would find nothing there.
 * An older slug may hold anything. It is encoded, so it stays one path segment,
 * except "." and "..": those stay as they are when encoded, and a browser would
 * resolve them away from /list. Both are under the minimum.
 */
export function publicListPath(slug: string | null | undefined): string | null {
  return slug && slug.length >= SLUG_MIN ? `/list/${encodeURIComponent(slug)}` : null;
}
