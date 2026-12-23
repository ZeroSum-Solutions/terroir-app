/** Where guests read a published list. The name is encoded, so it always stays one path segment. */
export const publicListPath = (slug: string) => `/list/${encodeURIComponent(slug)}`;
