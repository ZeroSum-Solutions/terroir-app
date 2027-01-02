import { act, useLayoutEffect, useRef, useState } from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { cleanup, click, mount } from "@/test/render";

import { button, tap } from "../safety/safety-test-helpers";
import type { Held } from "./held-screen";
import { useSheetsAside } from "./use-sheets-aside";

const ASKING: Held = { message: null }, STUCK: Held = { message: "We can't say who is here." };
const pressed = vi.fn<(where: string) => void>();
let hold: (held: Held | null, isGone?: boolean) => Promise<void>;

/** A page with a button on it and one on its open sheet. `atOnce` taps the one on the sheet in the same moment as the page is drawn. */
function Page({ atOnce }: { atOnce?: boolean }) {
  const [held, setHeld] = useState<Held | null>(null), [isGone, setGone] = useState(false);
  const around = useSheetsAside(held), onSheet = useRef<HTMLButtonElement>(null);
  useLayoutEffect(() => { hold = (next, gone = false) => act(async () => { setHeld(next); setGone(gone); }); }, []);
  useLayoutEffect(() => { onSheet.current?.closest("dialog")?.showModal(); }, [isGone]);
  useLayoutEffect(() => {
    if (atOnce && held === null) onSheet.current?.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, detail: 2 }));
  }, [atOnce, held]);
  return (
    <>
      {held ? <button>Try again</button> : null}
      {isGone ? <p>Sign in</p> : (
        <div ref={around} tabIndex={-1}>
          <button onClick={() => pressed("page")}>Beside it</button>
          <dialog><button ref={onSheet} onClick={() => pressed("sheet")}>On the sheet</button></dialog>
        </div>
      )}
    </>
  );
}
const both = async (press: typeof tap) => {
  pressed.mockClear();
  await press(button("Beside it"));
  await press(button("On the sheet"));
  return pressed.mock.calls.flat();
};
const pass = (time: number) => act(async () => { vi.advanceTimersByTime(time); });
const isOpen = () => document.querySelector("dialog")!.open;
const ALL = ["page", "sheet"];

beforeEach(() => { vi.useFakeTimers(); });
afterEach(async () => { await cleanup(); vi.useRealTimers(); });

it("takes no tap for a moment after a tap on the held page brought it back, on a sheet or beside it, and every press from a keyboard", async () => {
  await mount(<Page />);
  expect([isOpen(), await both(tap)]).toEqual([true, ALL]);
  await hold(STUCK);
  expect(isOpen()).toBe(false);
  await tap(button("Try again"));
  await hold(ASKING);
  await hold(null);
  expect([isOpen(), await both(tap), await both(click)]).toEqual([true, [], ALL]);
  await pass(399);
  expect(await both(tap)).toEqual([]);
  await pass(1);
  expect(await both(tap)).toEqual(ALL);
});

it("does the same when the held page is tapped while it is still asking", async () => {
  await mount(<Page />);
  await hold(ASKING);
  await tap(button("Try again"));
  await hold(null);
  expect([isOpen(), await both(tap)]).toEqual([true, []]);
});

// What comes back reads again, and an answer that somebody else is here holds it at once.
it("does the same when the page is held once more in that moment, and nobody taps it then", async () => {
  await mount(<Page />);
  await hold(STUCK);
  await tap(button("Try again"));
  await hold(null);
  await pass(399);
  await hold(ASKING);
  await pass(5_000);
  await hold(null);
  await pass(399);
  expect([isOpen(), await both(tap)]).toEqual([true, []]);
  await pass(1);
  expect(await both(tap)).toEqual(ALL);
});

it("takes every tap when nobody tapped the held page", async () => {
  await mount(<Page />);
  for (const held of [ASKING, STUCK]) {
    await hold(held);
    if (held === STUCK) await click(button("Try again")); // From a keyboard, which has no second half.
    await hold(null);
    expect([isOpen(), await both(tap)]).toEqual([true, ALL]);
  }
});

it.each([["came back", false], ["was gone when the answer came", true]])("holds once: a page that %s takes every tap the next time", async (_, isGone) => {
  await mount(<Page />);
  await hold(STUCK);
  await tap(button("Try again"));
  await hold(null, isGone);
  await pass(isGone ? 0 : 400);
  await hold(null);
  await hold(ASKING);
  await hold(null);
  expect(await both(tap)).toEqual(ALL);
});

it("takes none from the moment that the page is drawn", async () => {
  await mount(<Page atOnce />);
  await hold(STUCK);
  await tap(button("Try again"));
  pressed.mockClear();
  await hold(null);
  expect([isOpen(), pressed.mock.calls]).toEqual([true, []]);
});
