/**
 * Whether the person is still where they pressed, so an answer may move the focus: nothing has it, because a button loses it
 * while it is busy, or something in `place` does. Or something around `stays` has it, which is a part of the page that is
 * still there: nobody chooses that. A press on a button in Safari and one on plain text put the focus there.
 */
export function focusIsFree(place: Element | null | undefined, stays: Element | null | undefined = place): boolean {
  const active = document.activeElement;
  return active === null || active === document.body || place?.contains(active) === true || (stays != null && active.contains(stays));
}
