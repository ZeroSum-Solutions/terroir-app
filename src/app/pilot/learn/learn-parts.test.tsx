import { act, useState } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { requestPilotVisibilityCheck } from "@/lib/pilot/navigation-events";
import { cleanup, mount } from "@/test/render";

import { button, loseFocus } from "./learn.test-helper";
import { Own } from "./learn-parts";

afterEach(async () => {
  await cleanup();
  vi.restoreAllMocks();
});

/** A part of the reader's own, whose check has come out, is on its way or got no answer. */
async function open() {
  let show!: (state: "here" | "asking" | "failed") => void;
  function Page() {
    const [state, setState] = useState("here");
    show = setState;
    return <Own shown={state === "here"} failed={state === "failed"}><button type="button">Mark as done</button></Own>;
  }
  const page = await mount(<Page />), mark = button(page, "Mark as done");
  return {
    page, mark,
    /** The page asks again who is here, as it does on a return to the tab. */
    async check(...states: Parameters<typeof show>[0][]) {
      await act(async () => requestPilotVisibilityCheck());
      for (const state of states) { await act(async () => show(state)); loseFocus(); }
    },
  };
}

describe("a part of the reader's own", () => {
  it("keeps its place while it is asked who is here, and leaves no hole once that failed", async () => {
    const { mark, check } = await open();
    await check("asking");
    expect(mark.closest(".invisible[inert]:not([hidden])")).not.toBeNull();
    await check("failed");
    expect(mark.closest("[inert][hidden]")).not.toBeNull();
    await check("here");
    expect(mark.closest("[inert], [hidden], .invisible")).toBeNull();
  });

  it("gives the focus back where it was, unless the person has moved it since", async () => {
    const { page, mark, check } = await open(), other = page.appendChild(document.createElement("input"));
    mark.focus();
    await check("asking");
    expect(document.activeElement).toBe(document.body);
    await check("here");
    expect(document.activeElement).toBe(mark);
    // It is not remembered for the next time.
    mark.blur();
    await check("asking", "here");
    expect(document.activeElement).toBe(document.body);
    mark.focus();
    await check("asking");
    other.focus();
    await check("here");
    expect(document.activeElement).toBe(other);
  });

  it("brings that place back into view only when it was gone meanwhile, and only for someone who was there", async () => {
    const { mark, check } = await open();
    mark.focus();
    const focus = vi.spyOn(HTMLElement.prototype, "focus"), box = vi.spyOn(mark, "getBoundingClientRect");
    for (const [states, top, preventScroll] of [[["asking", "here"], 300, true], [["asking", "failed", "here"], 300, false], [["asking", "here"], 300, true], [["asking", "failed", "here"], -900, true], [["asking", "failed", "here"], 5000, true]] as const) {
      box.mockReturnValue({ top, bottom: top + 44 } as DOMRect);
      await check(...states);
      expect(document.activeElement).toBe(mark);
      expect(focus).toHaveBeenLastCalledWith({ preventScroll });
    }
  });
});
