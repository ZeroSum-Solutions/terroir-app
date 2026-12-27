import { act, useLayoutEffect, useRef, useState } from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { cleanup, click, mount } from "@/test/render";

import { button, tap } from "./safety-test-helpers";
import { useSettledPress } from "./settled-press";

const pressed = vi.fn();
let clock: ReturnType<typeof vi.spyOn>, change: (value: string) => void;

/** `atOnce` presses the button in the same moment as the change is drawn. */
function Buttons({ atOnce }: { atOnce?: boolean }) {
  const [value, setValue] = useState("first");
  const settledPress = useSettledPress(value);
  const inside = useRef<HTMLButtonElement>(null);
  useLayoutEffect(() => {
    change = setValue;
    if (atOnce && value !== "first") inside.current?.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, detail: 1 }));
  }, [atOnce, value]);
  return <div onClickCapture={settledPress}><button ref={inside} onClick={pressed}>Inside</button></div>;
}

beforeEach(() => { pressed.mockClear(); clock = vi.spyOn(performance, "now").mockReturnValue(10_000); });
afterEach(async () => { await cleanup(); vi.restoreAllMocks(); });

it("lets no tap through until things have stood still for a moment, and every press from a keyboard", async () => {
  await mount(<Buttons />);
  clock.mockReturnValue(20_000);
  await tap(button("Inside"));
  expect(pressed).toHaveBeenCalledTimes(1);
  await act(async () => change("second"));
  clock.mockReturnValue(20_400);
  await tap(button("Inside"));
  expect(pressed).toHaveBeenCalledTimes(1);
  await click(button("Inside"));
  expect(pressed).toHaveBeenCalledTimes(2);
  clock.mockReturnValue(20_401);
  await tap(button("Inside"));
  expect(pressed).toHaveBeenCalledTimes(3);
});

it("holds from the moment the change is drawn", async () => {
  await mount(<Buttons atOnce />);
  clock.mockReturnValue(20_000);
  await act(async () => change("second"));
  expect(pressed).not.toHaveBeenCalled();
});
