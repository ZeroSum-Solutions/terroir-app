/**
 * Whether the person is still where they pressed, so an answer may move the focus: nothing has it, because a button loses it
 * while it is busy, or something in `place` does.
 */
export function focusIsFree(place?: Element | null): boolean {
  const active = document.activeElement;
  return active === null || active === document.body || place?.contains(active) === true;
}
