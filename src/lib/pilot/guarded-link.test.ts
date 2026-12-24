import { afterEach, describe, expect, it, vi } from "vitest";
import type { MouseEvent } from "react";
import { guarded } from "./guarded-link";

const heard = vi.fn();
const refuse = (event: Event) => { heard((event as CustomEvent).detail); event.preventDefault(); };
afterEach(() => { window.removeEventListener("terroir:workspace-navigation", refuse); heard.mockReset(); });

/** The parts of a click that the helper reads. */
function click(init: Partial<{ metaKey: boolean; ctrlKey: boolean; shiftKey: boolean; altKey: boolean; button: number }> = {}) {
  const event = { metaKey: false, ctrlKey: false, shiftKey: false, altKey: false, button: 0, ...init, preventDefault: vi.fn() };
  return event as typeof event & MouseEvent<HTMLAnchorElement>;
}

describe("guarded", () => {
  it("asks first on a plain click, and stops the link when the answer is no", () => {
    window.addEventListener("terroir:workspace-navigation", refuse);
    const onAllowed = vi.fn();
    const event = click();
    guarded("/pilot/team", { onAllowed })(event);
    expect(heard).toHaveBeenCalledExactlyOnceWith({ destination: "/pilot/team" });
    expect(event.preventDefault).toHaveBeenCalledOnce();
    expect(onAllowed).not.toHaveBeenCalled();
  });

  it("lets the link go and tells the caller when nobody objects", () => {
    const onAllowed = vi.fn();
    const event = click();
    guarded("/pilot/team", { onAllowed })(event);
    expect(event.preventDefault).not.toHaveBeenCalled();
    expect(onAllowed).toHaveBeenCalledOnce();
  });

  it.each([
    ["meta", { metaKey: true }], ["ctrl", { ctrlKey: true }], ["shift", { shiftKey: true }], ["alt", { altKey: true }], ["middle button", { button: 1 }],
  ])("does not ask, stop or call back for a %s click that opens another tab", (_name, init) => {
    window.addEventListener("terroir:workspace-navigation", refuse);
    const onAllowed = vi.fn();
    const event = click(init);
    guarded("/pilot/team", { onAllowed })(event);
    expect(heard).not.toHaveBeenCalled();
    expect(event.preventDefault).not.toHaveBeenCalled();
    expect(onAllowed).not.toHaveBeenCalled();
  });
});
