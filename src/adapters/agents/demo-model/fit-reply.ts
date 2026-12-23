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

/** One line per entry, as many as fit. `left` says how many were left out, in the entries' own words. */
export function fitEntries(header: string, entries: readonly string[], left: (count: number) => string, notes: readonly string[], max: number, limit: number): string {
  const render = (shown: number) => {
    const cut = entries.length - shown;
    return { body: [header, ...entries.slice(0, shown)].join("\n"), notes: [...(cut > 0 ? [left(cut)] : []), ...notes] };
  };
  let shown = Math.min(entries.length, max);
  while (shown > 1 && replyLength(render(shown).body, render(shown).notes) > limit) shown -= 1;
  const { body, notes: closing } = render(shown);
  return fitReply(body, closing, limit);
}
