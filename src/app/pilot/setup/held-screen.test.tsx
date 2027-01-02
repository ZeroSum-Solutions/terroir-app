import { act, useLayoutEffect, useState } from "react";
import { afterEach, expect, it } from "vitest";

import { cleanup, click, mount } from "@/test/render";

import { button } from "../safety/safety-test-helpers";
import { HeldScreen, type Held } from "./held-screen";

const ASKING: Held = { message: null }, LOST: Held = { message: "We can't say who is here." };
let hold: (outer: Held | null, inner: Held | null) => Promise<void>;

/** One held page in another, as where a person's sign-in and the page itself are read one after the other. */
function Page() {
  const [held, setHeld] = useState<{ outer: Held | null; inner: Held | null }>({ outer: null, inner: null });
  useLayoutEffect(() => { hold = async (outer, inner) => { await act(async () => { setHeld({ outer, inner }); }); letGo(); }; }, []);
  return (
    <HeldScreen held={held.outer} onRetry={() => undefined}>
      <button>Beside it</button>
      <HeldScreen held={held.inner} onRetry={() => undefined}><input aria-label="A note" /></HeldScreen>
    </HeldScreen>
  );
}
/** A browser takes the focus from what is hidden, and from what is gone. */
const letGo = () => { const active = document.activeElement; if (active instanceof HTMLElement && active.closest("[hidden]")) active.blur(); };
/** Somebody comes back to the tab, so both pages are hidden until each is read again. */
const comeBack = async () => { await act(async () => { window.dispatchEvent(new Event("terroir:session-changed")); }); letGo(); await hold(ASKING, ASKING); };
const note = () => document.querySelector<HTMLInputElement>("[aria-label='A note']")!;

/** The page in the page fails first, then the one around it, whose "Try again" brings both back, one after the other. */
async function loseBoth() {
  await mount(<Page />);
  act(() => note().focus());
  await comeBack();
  await hold(null, LOST);
  await comeBack();
  await hold(LOST, ASKING);
  await click(button("Try again"));
  await hold(null, ASKING);
}

afterEach(cleanup);

it("gives the field its focus back when the page around it came back first and took the focus", async () => {
  await loseBoth();
  const around = document.activeElement;
  expect([around === document.body, around?.contains(note())]).toEqual([false, true]);
  await hold(null, null);
  expect(document.activeElement).toBe(note());
});

it("leaves the focus where the person put it in the meantime", async () => {
  await loseBoth();
  act(() => button("Beside it").focus());
  await hold(null, null);
  expect(document.activeElement).toBe(button("Beside it"));
});

it("gives the field its focus back when both come back in the same moment", async () => {
  await mount(<Page />);
  act(() => note().focus());
  await comeBack();
  expect(document.activeElement).toBe(document.body);
  await hold(LOST, ASKING);
  await click(button("Try again"));
  await hold(null, null);
  expect(document.activeElement).toBe(note());
});
