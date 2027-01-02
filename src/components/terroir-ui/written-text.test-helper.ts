import { act } from "react";
import { vi } from "vitest";

/** One text of blank lines, 901 lines tall. */
export const LONG = `Start${"\n".repeat(900)}end`;
const LINE = 24, CUT = "line-clamp-[30]";
const linesOf = (box: Element) => (box.closest("[hidden]") ? 0 : (box.textContent ?? "").split("\n").length);
/** Whether the page shows only the start of this text. */
export const isCut = (page: ParentNode, text: string) => [...page.querySelectorAll("p[dir=auto]")].find((one) => one.textContent === text)!.classList.contains(CUT);

/** There is no layout here: a line is 24 px high, and a line break makes one. `room` is how many lines fit before the words are cut. */
export function pretendLines() {
  let sizes: (() => void)[] = [];
  const lines = {
    room: 30, heightOf: (box: Element) => (box.classList.contains(CUT) ? Math.min(linesOf(box), lines.room) : linesOf(box)) * LINE,
    /** How many texts are watched. */ watched: () => sizes.length,
    /** As the browser does when a box gets another size. */ resize: () => act(async () => { for (const tell of sizes) tell(); }),
  };
  vi.stubGlobal("ResizeObserver", class {
    private tell: (() => void) | null = null;
    constructor(private readonly told: () => void) {}
    observe() { this.tell = () => this.told(); sizes = [...sizes, this.tell]; }
    unobserve() {}
    disconnect() { sizes = sizes.filter((tell) => tell !== this.tell); }
  });
  vi.spyOn(Element.prototype, "scrollHeight", "get").mockImplementation(function (this: Element) { return linesOf(this) * LINE; });
  vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockImplementation(function (this: Element) { return lines.heightOf(this); });
  return lines;
}
