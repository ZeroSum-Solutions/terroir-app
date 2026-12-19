import { useState } from "react";
import { afterEach, describe, expect, it } from "vitest";
import { cleanup, click, mount } from "@/test/render";
import { useKeyedAnnouncement } from "./use-keyed-announcement";

function Probe() {
  const [state, setState] = useState({ id: "all", text: "15 wines · 87 sealed" });
  const announced = useKeyedAnnouncement(state.id, state.text);
  return (
    <>
      <p role="status">{announced}</p>
      <button type="button" onClick={() => setState({ id: "all", text: "15 wines · 86 sealed" })}>Stock</button>
      <button type="button" onClick={() => setState({ id: "all", text: "15 wines · 87 sealed" })}>Stock back</button>
      <button type="button" onClick={() => setState({ id: "hold", text: "3 wines · 9 sealed" })}>Filter</button>
    </>
  );
}

afterEach(async () => {
  await cleanup();
});

describe("useKeyedAnnouncement", () => {
  it("changes only when the key does", async () => {
    const container = await mount(<Probe />);
    const status = () => container.querySelector('[role="status"]')?.textContent;
    const button = (text: string) => [...container.querySelectorAll("button")].find((item) => item.textContent === text)!;
    expect(status()).toBe("15 wines · 87 sealed");

    // A confirmed stock change under the same filter is left to the change log,
    // and the region is emptied rather than left holding figures the screen no longer shows.
    await click(button("Stock"));
    expect(status()).toBe("");

    // A change that restores the old figures is not spoken a second time by this region.
    await click(button("Stock back"));
    expect(status()).toBe("");

    await click(button("Filter"));
    expect(status()).toBe("3 wines · 9 sealed");
  });
});
