import { expect, it, vi } from "vitest";

import { onceClosed } from "./once-closed";

it("acts once, when the sheet has closed for good", () => {
  const sheet = document.createElement("dialog"), then = vi.fn();
  const close = () => sheet.dispatchEvent(new Event("close"));
  onceClosed(sheet, then);
  // It opened itself again while it was still sending.
  sheet.setAttribute("open", "");
  close();
  expect(then).not.toHaveBeenCalled();
  sheet.removeAttribute("open");
  close();
  close();
  expect(then).toHaveBeenCalledTimes(1);
});
