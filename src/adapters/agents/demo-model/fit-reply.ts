const closing = (notes: readonly string[]) => (notes.length > 0 ? `\n\n${notes.join("\n")}` : "");

/** How long the whole reply would be before any cutting. */
export function replyLength(body: string, notes: readonly string[]): number {
  return body.length + closing(notes).length;
}

/** Joins an answer to its closing notes. If it is too long the answer is cut, never the notes that say what is missing. */
export function fitReply(body: string, notes: readonly string[], limit: number): string {
  const tail = closing(notes);
  const room = limit - tail.length;
  // A cut can land inside a two-part character, so drop the half that is left.
  return `${body.length > room ? `${body.slice(0, Math.max(0, room - 1)).replace(/[\uD800-\uDBFF]$/, "")}…` : body}${tail}`;
}
