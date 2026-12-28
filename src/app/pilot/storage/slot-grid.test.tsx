import { act, useState } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { Row } from "@/domains/pilot/storage/port";
import { cleanup, click, mount } from "@/test/render";
import { SlotGrid, type Opening } from "./slot-grid";

const row = (columns: number, missing: number[] = []): Row => ({ columns, holds: 1, pile: false, missing, height: 10 });
const rows = [row(4, [2]), row(2), row(4)];
const show = ({ row: number, column }: Opening) => ({ words: `${number}/${column}`, look: "empty" as const });
const buttons = (shown: Element) => [...shown.querySelectorAll("button")];
const names = (shown: Element) => buttons(shown).map((one) => one.getAttribute("aria-label"));
const stops = (shown: Element) => buttons(shown).filter((one) => one.tabIndex === 0).map((one) => one.getAttribute("aria-label"));
const focused = () => document.activeElement?.getAttribute("aria-label");
async function keys(...pressed: string[]) {
  for (const key of pressed) await act(async () => { document.activeElement!.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true })); });
}
Element.prototype.scrollIntoView = vi.fn();
afterEach(cleanup);

describe("as the page of a unit shows it", () => {
  it("has a button for each opening and none where there is no opening", async () => {
    const pressed = vi.fn();
    const shown = await mount(<SlotGrid label="Kitchen rack" rows={rows} show={show} onPress={pressed} />);
    expect(shown.querySelector('[role="grid"]')!.getAttribute("aria-label")).toBe("Kitchen rack");
    expect(shown.textContent).toBe("1234112212343");
    expect(names(shown)).toEqual(["1/1", "1/3", "1/4", "2/1", "2/2", "3/1", "3/2", "3/3", "3/4"]);
    expect([...shown.querySelectorAll('[role="gridcell"]')].map((one) => one.getAttribute("aria-colindex"))).toEqual(["1", "3", "4", "1", "2", "1", "2", "3", "4"]);
    expect(shown.querySelector('[role="grid"]')!.getAttribute("aria-colcount")).toBe("4");
    await click(buttons(shown)[1]);
    expect(pressed).toHaveBeenCalledWith({ row: 1, column: 3 });
  });

  it("is one stop for the Tab key, and the arrows go on from there", async () => {
    const shown = await mount(<SlotGrid label="Kitchen rack" rows={rows} show={show} onPress={() => undefined} />);
    expect(stops(shown)).toEqual(["1/1"]);
    await act(async () => { buttons(shown)[0].focus(); });
    await keys("ArrowRight");
    expect(focused()).toBe("1/3");
    await keys("ArrowLeft", "ArrowLeft", "ArrowUp");
    expect(focused()).toBe("1/1");
    await keys("End");
    expect(focused()).toBe("1/4");
    await keys("ArrowDown");
    expect(focused()).toBe("2/2");
    await keys("Home", "ArrowDown", "ArrowDown", "End", "ArrowRight");
    expect(focused()).toBe("3/4");
    expect(stops(shown)).toEqual(["3/4"]);
  });

  it("keeps a stop when the opening that had it goes", async () => {
    function Shrinks() {
      const [now, setNow] = useState(rows);
      return <SlotGrid label="Kitchen rack" rows={now} show={show} onPress={() => setNow([row(3, [3])])} />;
    }
    const shown = await mount(<Shrinks />);
    await act(async () => { buttons(shown).at(-1)!.focus(); });
    await click(buttons(shown).at(-1)!);
    expect(names(shown)).toEqual(["1/1", "1/2"]);
    expect([stops(shown), focused()]).toEqual([["1/2"], "1/2"]);
  });

  it("goes to the opening that the page names, and shows the one that is lit", async () => {
    const lit = (at: Opening) => ({ ...show(at), look: "full" as const, lit: at.row === 3 && at.column === 2 });
    const shown = await mount(<SlotGrid label="Kitchen rack" rows={rows} show={lit} onPress={() => undefined} focus={{ at: { row: 3, column: 2 }, turn: 0 }} />);
    expect(focused()).toBe("3/2");
    expect(shown.querySelectorAll("[data-lit]")).toHaveLength(1);
  });

  it("goes to the Tab key's stop when the opening is gone", async () => {
    await mount(<SlotGrid label="Kitchen rack" rows={rows} show={show} onPress={() => undefined} focus={{ at: { row: 9, column: 9 }, turn: 1 }} />);
    expect(focused()).toBe("3/4");
  });
});

describe("as the page that changes the rows shows it", () => {
  it("has the gaps and the row numbers as buttons too", async () => {
    const chosen = vi.fn();
    const shown = await mount(<SlotGrid label="Rows" rows={rows} gaps rowPress={{ selected: 2, onSelect: chosen }} show={show} onPress={() => undefined} />);
    expect(names(shown).slice(0, 6)).toEqual(["Row 1", "1/1", "1/2", "1/3", "1/4", "Row 2"]);
    expect(buttons(shown).filter((one) => one.getAttribute("aria-pressed") === "true").map((one) => one.textContent)).toEqual(["2"]);
    expect(stops(shown)).toEqual(["Row 1"]);
    // A row's number is a cell too now, so the openings come after it.
    expect(shown.querySelector('[role="grid"]')!.getAttribute("aria-colcount")).toBe("5");
    expect([...shown.querySelectorAll('[role="row"]')[1].children].map((one) => one.getAttribute("aria-colindex"))).toEqual(["1", "2", "3"]);
    await act(async () => { buttons(shown)[0].focus(); });
    await keys("ArrowRight", "ArrowRight");
    expect(focused()).toBe("1/2");
    await click(buttons(shown)[5]);
    expect(chosen).toHaveBeenCalledWith(2);
  });

  it("leaves the shortcuts of the browser alone", async () => {
    const shown = await mount(<SlotGrid label="Rows" rows={rows} show={show} onPress={() => undefined} />);
    await act(async () => { buttons(shown)[1].focus(); });
    const back = new KeyboardEvent("keydown", { key: "ArrowLeft", altKey: true, bubbles: true, cancelable: true });
    await act(async () => { document.activeElement!.dispatchEvent(back); });
    expect([back.defaultPrevented, focused()]).toEqual([false, "1/3"]);
  });

  it("does nothing while it waits, and keeps the focus", async () => {
    const pressed = vi.fn();
    const shown = await mount(<SlotGrid label="Rows" rows={rows} show={show} onPress={pressed} waiting />);
    await act(async () => { buttons(shown)[1].focus(); });
    await click(buttons(shown)[1]);
    expect(pressed).not.toHaveBeenCalled();
    expect([focused(), buttons(shown)[1].getAttribute("aria-disabled")]).toEqual(["1/3", "true"]);
  });

  it("can be off", async () => {
    const shown = await mount(<SlotGrid label="Rows" rows={rows} show={show} onPress={() => undefined} disabled />);
    expect(buttons(shown).every((one) => one.disabled)).toBe(true);
  });
});
