/** Joins an answer to its closing notes. If it is too long the answer is cut, never the notes that say what is missing. */
export function fitReply(body: string, notes: readonly string[], limit: number): string {
  const tail = notes.length > 0 ? `\n\n${notes.join("\n")}` : "";
  const room = limit - tail.length;
  // A cut can land inside a two-part character, so drop the half that is left.
  return `${body.length > room ? `${body.slice(0, Math.max(0, room - 1)).replace(/[\uD800-\uDBFF]$/, "")}…` : body}${tail}`;
}
