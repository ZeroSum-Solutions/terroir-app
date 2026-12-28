/**
 * Does something once a sheet has closed for good. A browser closes it after a few presses of Escape whatever the page says, and
 * a sheet that is still sending opens itself again then: that is no end of it.
 */
export function onceClosed(sheet: HTMLDialogElement, then: () => void): void {
  const closed = () => {
    if (sheet.open) return;
    sheet.removeEventListener("close", closed);
    then();
  };
  sheet.addEventListener("close", closed);
}
