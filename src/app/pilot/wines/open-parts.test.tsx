import { act, createElement, useState, type ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { cleanup, click, mount } from "@/test/render";
import type { Asked } from "./find-address";
import { FindClient } from "./find-client";
import { FindPage } from "./find-page";
import { button, installWinesServer, later, row, server, sessionChanged, uuid, visible } from "./wines.test-helper";

vi.mock("next/link", () => ({ default: ({ children, scroll: _, ...props }: Record<string, unknown>) => createElement("a", props, children as ReactNode) }));
vi.mock("next/image", () => ({ default: () => createElement("img", { alt: "" }) }));
const router = vi.hoisted(() => ({ push: vi.fn(), replace: vi.fn() }));
/** The address of the page on the screen, which comes a little later than the browser's. */
const drawn = vi.hoisted(() => ({ search: "" }));
vi.mock("next/navigation", () => ({ useRouter: () => router, usePathname: () => "/pilot/wines", useSearchParams: () => new URLSearchParams(drawn.search) }));

installWinesServer();
beforeEach(() => {
  drawn.search = "";
  window.history.pushState({ ours: "stays" }, "", "/pilot/wines");
  Object.assign(server, { rows: [1, 2, 3, 4, 5, 6, 7].map((n) => row(n)), limit: 2 });
});
afterEach(async () => { await cleanup(); vi.unstubAllGlobals(); });

const open = (asked: Asked = {}) => { drawn.search = window.location.search; return mount(<FindClient asked={asked} />); };
const count = (page: Element) => page.querySelectorAll("li[tabindex]").length;
/** From where each part was asked for since the last time. */
const asks = () => server.reads.splice(0).flatMap((query) => query.view === "find" ? [query.cursor ?? null] : []);
const kept = () => window.history.state.winesPages;
/** As after a link to a wine and the browser's Back: the same place in the history, and the page drawn anew. */
const comeBack = async (asked?: Asked) => { await cleanup(); asks(); return open(asked); };
async function openParts(parts: number) {
  const page = await open();
  for (let n = 1; n < parts; n += 1) await click(button(page, "Show more"));
  return page;
}

describe("the parts of the list that were open", () => {
  it("are open again after Back, each once and in order, and nothing takes the focus", async () => {
    expect(count(await openParts(3))).toBe(6);
    expect(window.history.state).toEqual({ ours: "stays", winesPages: 3 });
    const page = await comeBack();
    expect([asks(), count(page)]).toEqual([[null, "2", "4"], 6]);
    expect([...page.querySelectorAll("li[tabindex] a")].map((one) => one.textContent)).toEqual([1, 2, 3, 4, 5, 6].map((n) => expect.stringContaining(`Cuvée ${n}`)));
    expect(document.activeElement).toBe(document.body);
    // From here it goes on as before.
    await click(button(page, "Show more"));
    expect([count(page), document.activeElement === page.querySelectorAll("li[tabindex]")[6], kept()]).toEqual([7, true, 4]);
  });

  it("show as they come, and are not forgotten by somebody who leaves before the last one", async () => {
    await openParts(3);
    const slow = later();
    server.onRead = async (reply, query) => { if (query.view === "find" && query.cursor === "2") await slow.wait; return reply(); };
    let page = await comeBack();
    expect([count(page), visible(page).includes("Looking for more wines…"), kept()]).toEqual([2, true, 3]);
    page = await comeBack();
    expect(kept()).toBe(3);
    await slow.release();
    expect([count(page), visible(page).includes("6 wines, and there are more.")]).toEqual([6, true]);
  });

  it("are open again for a link that says more than the list takes, or says it in another order", async () => {
    window.history.pushState({}, "", "/pilot/wines?style=red&text=exemple&from=else");
    const asked = { text: "exemple", style: "red" };
    await click(button(await open(asked), "Show more"));
    expect(kept()).toBe(2);
    expect([count(await comeBack(asked)), asks()]).toEqual([4, [null, "2"]]);
  });

  it("go on after a part that got no answer", async () => {
    await openParts(3);
    server.onRead = async (reply, query) => { if (query.view === "find" && query.cursor) throw new TypeError("Failed to fetch"); return reply(); };
    const page = await comeBack();
    expect([count(page), button(page, "Show more"), kept()]).toEqual([2, undefined, 3]);
    server.onRead = async (reply) => reply();
    await click(button(page, "Try again"));
    expect([count(page), kept()]).toEqual([6, 3]);
  });

  it("are fewer when there are fewer wines now", async () => {
    await openParts(4);
    server.rows = server.rows.slice(0, 3);
    expect([count(await comeBack()), asks(), kept()]).toEqual([3, [null, "2"], 2]);
  });

  it("start with one for whoever opens the list anew, or presses for the same words again", async () => {
    await openParts(3);
    window.history.pushState({}, "", "/pilot/wines?style=red");
    expect([count(await comeBack({ style: "red" })), asks()]).toEqual([2, [null]]);
    window.history.pushState({ winesPages: 3 }, "", "/pilot/wines");
    const page = await comeBack();
    expect(asks()).toHaveLength(3);
    await click(button(page, "Find wines"));
    expect([count(page), asks(), kept()]).toEqual([2, [null], 1]);
  });

  it("are not written to another page that the browser is at already", async () => {
    const page = await openParts(2), slow = later();
    server.onRead = async (reply) => { await slow.wait; return reply(); };
    await click(button(page, "Show more"));
    window.history.pushState({}, "", "/pilot/wines?text=else");
    await slow.release();
    expect([count(page), window.history.state]).toEqual([6, {}]);
  });

  it("are open again after another sign-in too", async () => {
    const page = await openParts(2);
    asks();
    await sessionChanged();
    expect([count(page), asks()]).toEqual([4, [null, "2"]]);
  });

  describe("when the page stays and only the words change", () => {
    let go: (asked: Asked) => void;
    function Page() {
      const [asked, setAsked] = useState<Asked>({});
      go = setAsked;
      return <FindClient asked={asked} />;
    }
    /** The browser is at the other place first, and then the page is drawn for it. */
    const at = (address: string, state: object) => window.history.pushState(state, "", address);
    const draw = (asked: Asked) => act(async () => { drawn.search = window.location.search; go(asked); });
    const other = "/pilot/wines?text=exemple", three = { winesPages: 3 };
    async function openThree() {
      at("/pilot/wines", three);
      const page = await mount(<Page />);
      expect(asks()).toHaveLength(3);
      return page;
    }

    it("begins each list at its top, also one that was here before", async () => {
      const page = await openThree();
      at(other, {});
      await draw({ text: "exemple" });
      expect([count(page), asks()]).toEqual([2, [null]]);
      await click(button(page, "Show more"));
      expect([count(page), asks(), kept()]).toEqual([4, ["2"], 2]);
      at("/pilot/wines", three);
      await draw({});
      expect([count(page), asks(), kept()]).toEqual([6, [null, "2", "4"], 3]);
      expect(page.querySelector("li[tabindex] a")!.textContent).toContain("Cuvée 1");
      at(other, {});
      await draw({ text: "exemple" });
      expect([count(page), asks(), window.history.state]).toEqual([2, [null], {}]);
    });

    it("leaves the number of the other place alone while this one is still on the screen", async () => {
      at("/pilot/wines", three);
      const slow = later();
      server.onRead = async (reply) => { await slow.wait; return reply(); };
      const page = await mount(<Page />);
      at(other, { winesPages: 2 });
      await slow.release();
      expect([count(page), asks(), kept()]).toEqual([2, [null], 2]);
      await click(button(page, "Show more"));
      await click(button(page, "Find wines"));
      expect(kept()).toBe(2);
      await draw({ text: "exemple" });
      expect([count(page), kept()]).toEqual([4, 2]);
    });

    it("doesn't take the focus for a press in the list before", async () => {
      const page = await openThree(), slow = later();
      at(other, {});
      await draw({ text: "exemple" });
      server.onRead = async (reply, query) => { if (query.view === "find" && query.text) await slow.wait; return reply(); };
      await click(button(page, "Show more"));
      at("/pilot/wines", three);
      await draw({});
      await slow.release();
      expect([count(page), document.activeElement]).toEqual([6, document.body]);
    });
  });

  it("ask once for what members rated and paid, however late that comes", async () => {
    await openParts(3);
    server.totals = [1, 3, 5].map((n) => ({ wineId: uuid(n), rating: { count: n, average: null }, prices: [] }));
    const slow = later(), answer = vi.mocked(fetch).getMockImplementation()!, asked: string[] = [];
    vi.mocked(fetch).mockImplementation(async (address, init) => {
      const url = new URL(String(address), "http://local.test");
      if (url.pathname === "/api/pilot/reviews") { asked.push(...url.searchParams.get("wineIds")!.split(",")); await slow.wait; }
      return answer(address, init);
    });
    const page = await comeBack();
    expect(asked).toEqual([1, 2, 3, 4, 5, 6].map(uuid));
    await slow.release();
    expect([...page.querySelectorAll("li[tabindex]")].map((one) => /\d ratings?/.exec(one.textContent!)?.[0])).toEqual(["1 rating", undefined, "3 ratings", undefined, "5 ratings", undefined]);
  });

  it("are not kept where the address doesn't say what the list is about", async () => {
    const page = await mount(<FindPage text="" not={null} onFind={() => {}} onChoose={() => {}} />);
    await click(button(page, "Show more"));
    expect([count(page), window.history.state]).toEqual([4, { ours: "stays" }]);
  });
});
