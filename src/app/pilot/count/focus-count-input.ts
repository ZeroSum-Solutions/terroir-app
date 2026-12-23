/** Moves focus to one line's number, first opening the folded part of its place when it sits in one. */
export function focusCountInput(key: string): boolean {
  const target = [...document.querySelectorAll<HTMLInputElement>("input[data-count-key]")].find(input => input.dataset.countKey === key);
  if (!target || target.disabled) return false;
  const fold = target.closest("details");
  if (fold) fold.open = true;
  target.focus();
  return document.activeElement === target;
}
