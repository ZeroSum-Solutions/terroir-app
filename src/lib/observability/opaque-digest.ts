/**
 * Next names a server render error in the browser by a digest: a 32-bit
 * one-way hash of the message and stack, printed as digits. Next also passes
 * through a digest that was already on the error, which could be any text, so
 * only the hash form is ever shown or logged.
 */
export function opaqueDigest(error: unknown): string | null {
  if (typeof error !== "object" || error === null) return null;
  const digest = (error as { digest?: unknown }).digest;
  return typeof digest === "string" && /^\d{1,10}$/.test(digest) ? digest : null;
}
