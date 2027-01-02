/** Each page is a request. More than this many aren't opened by themselves. */
const MOST = 50;
/** An address in one spelling. What stands behind `#` is a place on the same page. */
function spelled(address: string): string {
  const { pathname, searchParams } = new URL(address, window.location.href);
  return `${pathname}?${searchParams}`;
}

/**
 * How many pages of a list were open, kept with the page in the browser's history. So the older rows are there again after Back,
 * a reload or a return from another site, and who opens the page anew starts from the top. Only the number is kept: nothing tells
 * who was here or what they saw.
 *
 * `list` is a name of its own, as a page can have several. `address` is the one of the page that the list stands on. After Back the
 * browser is at the other page before the router has drawn that, so a list that is still here must not take that page's number, or
 * leave its own there.
 */
export function openPages(list: string, address: string) {
  const key = `${list}Pages`;
  const isHere = () => spelled(window.location.href) === spelled(address);
  /** One, when this place in the history knows of no more. */
  function before(): number {
    const kept: unknown = isHere() ? window.history.state?.[key] : null;
    return typeof kept === "number" && Number.isInteger(kept) ? Math.min(Math.max(kept, 1), MOST) : 1;
  }
  function keep(pages: number): void {
    // The router keeps its own part in the same place.
    if (isHere() && pages !== before()) window.history.replaceState({ ...window.history.state, [key]: pages }, "");
  }
  return { before, keep };
}
