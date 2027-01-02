import { act, useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { cleanup, click, mount } from "@/test/render";

import { WrittenText } from "./written-text";
import { isCut, LONG, pretendLines } from "./written-text.test-helper";

let lines: ReturnType<typeof pretendLines>;
beforeEach(() => { lines = pretendLines(); });
afterEach(async () => {
  await cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});
const button = (page: ParentNode) => page.querySelector("button");
/** How much taller the words are once they are open. */
const MORE = 871 * 24;
const press = (page: ParentNode) => click(button(page)!);

describe("what somebody typed", () => {
  it("has no button when all of it shows", async () => {
    const page = await mount(<WrittenText text={`Cherry.${"\n".repeat(29)}`} />);
    expect(button(page)).toBeNull();
  });

  it("starts with its first lines, and a button opens the rest and closes it again", async () => {
    const page = await mount(<WrittenText text={LONG} className="text-body" />);
    expect([isCut(page, LONG), button(page)?.textContent]).toEqual([true, "Show all"]);
    button(page)!.focus();
    await press(page);
    expect([isCut(page, LONG), document.activeElement?.textContent]).toEqual([false, "Show less"]);
    await press(page);
    expect([isCut(page, LONG), document.activeElement?.textContent]).toEqual([true, "Show all"]);
  });

  it("finds out again when the width changes or a font arrives, and stops asking once it is gone", async () => {
    const fonts = new EventTarget(), left = vi.spyOn(fonts, "removeEventListener");
    Object.defineProperty(document, "fonts", { value: fonts, configurable: true });
    lines.room = 1000;
    const page = await mount(<WrittenText text={LONG} />);
    expect(button(page)).toBeNull();
    lines.room = 30;
    await act(async () => { fonts.dispatchEvent(new Event("loadingdone")); });
    expect(button(page)?.textContent).toBe("Show all");
    lines.room = 1000;
    await lines.resize();
    expect(button(page)).toBeNull();
    await cleanup();
    expect([lines.watched(), left.mock.calls.length]).toEqual([0, 1]);
    Reflect.deleteProperty(document, "fonts");
  });

  it("keeps the button that was pressed, also when there is room for all of it since", async () => {
    const page = await mount(<WrittenText text={LONG} />);
    button(page)!.focus();
    await press(page);
    lines.room = 1000;
    await press(page);
    await lines.resize();
    expect(document.activeElement?.textContent).toBe("Show all");
  });

  it("stays open while the page around it is drawn again, and another text starts closed", async () => {
    let set!: (text: string) => void;
    function Page() {
      const [text, setText] = useState(LONG), [, draw] = useState({});
      return <div ref={() => { set = (now) => { setText(now); draw({}); }; }}><WrittenText text={text} /></div>;
    }
    const page = await mount(<Page />);
    await press(page);
    await act(async () => set(LONG));
    expect(isCut(page, LONG)).toBe(false);
    await act(async () => set(`${LONG}.`));
    expect(isCut(page, `${LONG}.`)).toBe(true);
  });

  /** A page or a sheet with 100 px above the words. Once the new lines are there, it has moved by them, as Chromium does it. */
  describe.each(["the page", "a sheet"])("in %s", (place) => {
    it("stays at the line that the reader was on when it opens, keeps the button where it was when it closes, and then says so", async () => {
      const onTurn = vi.fn();
      const page = await mount(<div style={{ overflowY: "auto" }}><WrittenText text={LONG} onTurn={onTurn} /></div>);
      const sheet = page.firstElementChild!, words = page.querySelector("p")!, scroller = place === "a sheet" ? sheet : document.scrollingElement ?? document.documentElement;
      // A sheet has more in it than it shows. On the page the same part is as high as what is in it.
      vi.spyOn(sheet, "clientHeight", "get").mockImplementation(() => (place === "a sheet" ? 500 : sheet.scrollHeight));
      let isMoved = false;
      vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(function (this: Element) {
        if (!isMoved && !isCut(page, LONG)) { isMoved = true; scroller.scrollTop += MORE; }
        const top = 100 - scroller.scrollTop;
        return new DOMRect(0, this === words ? top : top + lines.heightOf(words), 300, 44);
      });
      scroller.scrollTop = 400;
      const topOf = (part: Element) => part.getBoundingClientRect().top;
      await press(page);
      expect([topOf(words), onTurn.mock.calls.length]).toEqual([-300, 1]);
      scroller.scrollTop = 21_500;
      const at = topOf(button(page)!);
      await press(page);
      expect([topOf(button(page)!), scroller.scrollTop, onTurn.mock.calls.length]).toEqual([at, 21_500 - MORE, 2]);
      scroller.scrollTop = 0;
    });
  });

  it("leaves the page behind a sheet alone once the sheet has room for all of it", async () => {
    const page = await mount(<dialog open><div style={{ overflowY: "auto" }}><WrittenText text={LONG} /></div></dialog>), behind = document.scrollingElement ?? document.documentElement;
    vi.spyOn(page.querySelector("dialog > div")!, "clientHeight", "get").mockReturnValue(1e6);
    vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(function (this: Element) { return new DOMRect(0, isCut(page, LONG) ? 200 : 0, 300, 44); });
    behind.scrollTop = 700;
    await press(page);
    const opened = behind.scrollTop;
    await press(page);
    expect([opened, behind.scrollTop]).toEqual([700, 700]);
    behind.scrollTop = 0;
  });
});
