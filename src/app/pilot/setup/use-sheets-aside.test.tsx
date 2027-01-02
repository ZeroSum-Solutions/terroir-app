import { act, useLayoutEffect, useRef, useState } from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { cleanup, click, mount } from "@/test/render";

import { button, tap } from "../safety/safety-test-helpers";
import type { Held } from "./held-screen";
import { useSheetsAside } from "./use-sheets-aside";

const ASKING: Held = { message: null }, STUCK: Held = { message: "We can't say who is here." };
const pressed = vi.fn<(where: string) => void>();
let hold: (held: Held | null) => Promise<void>;

/** A page with a button on it and one on its open sheet. `atOnce` taps the one on the sheet in the same moment as the page is drawn. */
function Page({ atOnce }: { atOnce?: boolean }) {
  const [held, setHeld] = useState<Held | null>(null);
  const around = useSheetsAside(held), onSheet = useRef<HTMLButtonElement>(null);
  useLayoutEffect(() => { hold = (next) => act(async () => setHeld(next)); }, []);
  useLayoutEffect(() => { onSheet.current?.closest("dialog")?.showModal(); }, []);
  useLayoutEffect(() => {
    if (atOnce && held === null) onSheet.current?.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, detail: 2 }));
  }, [atOnce, held]);
  return (
    <div ref={around} tabIndex={-1}>
      <button onClick={() => pressed("page")}>Beside it</button>
      <dialog><button ref={onSheet} onClick={() => pressed("sheet")}>On the sheet</button></dialog>
    </div>
  );
}
const both = async (press: typeof tap) => {
  pressed.mockClear();
  await press(button("Beside it"));
  await press(button("On the sheet"));
  return pressed.mock.calls.flat();
};
const isOpen = () => document.querySelector("dialog")!.open;

beforeEach(() => { vi.useFakeTimers(); });
afterEach(async () => { await cleanup(); vi.useRealTimers(); });

it("takes no tap for a moment after the page comes back from its button, on a sheet or beside it, and every press from a keyboard", async () => {
  await mount(<Page />);
  expect([isOpen(), await both(tap)]).toEqual([true, ["page", "sheet"]]);
  await hold(STUCK);
  expect(isOpen()).toBe(false);
  await hold(ASKING);
  await hold(null);
  expect([isOpen(), await both(tap), await both(click)]).toEqual([true, [], ["page", "sheet"]]);
  await act(async () => { vi.advanceTimersByTime(399); });
  expect(await both(tap)).toEqual([]);
  await act(async () => { vi.advanceTimersByTime(1); });
  expect(await both(tap)).toEqual(["page", "sheet"]);
});

it("takes every tap when the page was only asked again, because nobody pressed a button for that", async () => {
  await mount(<Page />);
  await hold(ASKING);
  await hold(null);
  expect([isOpen(), await both(tap)]).toEqual([true, ["page", "sheet"]]);
});

it("holds once: a page that is asked again later takes every tap", async () => {
  await mount(<Page />);
  await hold(STUCK);
  await hold(null);
  await hold(ASKING);
  await hold(null);
  expect(await both(tap)).toEqual(["page", "sheet"]);
});

it("takes none from the moment that the page is drawn", async () => {
  await mount(<Page atOnce />);
  await hold(STUCK);
  pressed.mockClear();
  await hold(null);
  expect([isOpen(), pressed.mock.calls]).toEqual([true, []]);
});
