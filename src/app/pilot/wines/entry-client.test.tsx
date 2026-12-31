import { createElement, type ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { cleanup, click, mount } from "@/test/render";
import WinesPage from "./page";
import { ADA, button, ENTRY, installWinesServer, NEW, refusal, row, server, uuid, visible, Y2020 } from "./wines.test-helper";

vi.mock("next/link", () => ({ default: ({ children, scroll: _, ...props }: Record<string, unknown>) => createElement("a", props, children as ReactNode) }));
vi.mock("next/image", () => ({ default: () => createElement("img", { alt: "" }) }));
const router = vi.hoisted(() => ({ push: vi.fn(), replace: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => router }));

installWinesServer();
afterEach(async () => { await cleanup(); vi.unstubAllGlobals(); router.push.mockReset(); router.replace.mockReset(); });
const open = async (params: Record<string, string> = { entry: "77" }) => mount(await WinesPage({ searchParams: Promise.resolve(params) }));
const part = (page: Element, id: string) => page.querySelector(`[aria-labelledby="${id}"]`)!.textContent;
const linkTo = (page: Element, words: string) => [...page.querySelectorAll("a")].find((one) => one.textContent === words)?.getAttribute("href");

describe("a wine that only a catalog lists", () => {
  it("shows a visitor what the catalog knows, whose ratings they are, and how to add it", async () => {
    const page = await open(), text = visible(page);
    expect(page.querySelector("h1")!.textContent).toBe("Reserva");
    for (const words of ["Bodega Ejemplo", "Red · Rioja, Spain · Tempranillo", "1,234 X-Wines ratings", "X-Wines, CC0 1.0. From its source, not checked."]) expect(text).toContain(words);
    expect(part(page, "wine-catalog")).toContain("Alcohol13.5%BodyFull-bodiedAcidityHigh");
    expect(part(page, "wine-food")).toContain("Stewed beans");
    expect(part(page, "wine-food")).toContain("The dishes are from X-Wines");
    expect(part(page, "wine-region")).toContain("Rioja");
    expect(linkTo(page, "More from Bodega Ejemplo")).toBe("/pilot/wines?text=Bodega+Ejemplo");
    expect(linkTo(page, "Sign in to add it")).toBe(`/login?next=${encodeURIComponent("/pilot/wines?entry=77")}`);
    expect(server.reads).toEqual([{ view: "entry", catalog: "xwines", entryId: "77" }]);
  });

  it("gives each vintage an address, with its rating or that there is none", async () => {
    const rated = await open({ entry: "77", vintage: "2015" });
    expect(part(rated, "wine-vintages")).toContain("31 X-Wines ratings");
    expect(linkTo(rated, "2016")).toBe("/pilot/wines?entry=77&vintage=2016");
    expect(part(rated, "wine-year")).toContain("From the 2015 harvest");
    expect(part(await open({ entry: "77", vintage: "2016" }), "wine-vintages")).toContain("X-Wines has no ratings of this vintage.");
    expect(visible(await open({ entry: "77", vintage: "1999" }))).toContain("doesn't list the vintage in that link");
  });

  it("leaves out what the catalog doesn't know, and takes the dishes from the guide", async () => {
    server.entry = { ...ENTRY, vintages: [], catalog: { abv: null, body: null, acidity: null, dishes: [], rating: null } };
    const page = await open();
    for (const id of ["wine-catalog", "wine-vintages"]) expect(page.querySelector(`#${id}`)).toBeNull();
    expect(part(page, "wine-food")).toContain("Rules of thumb from Terroir's pairing guide.");
    expect(visible(page)).not.toContain("ratings");
  });

  it("goes to the page when somebody made one", async () => {
    server.entry = { ...ENTRY, wineId: uuid(5) };
    await open();
    expect(router.replace).toHaveBeenCalledWith(`/pilot/wines?id=${uuid(5)}`, { scroll: false });
  });

  it("says so when the link is wrong, and tries again after no answer", async () => {
    for (const entry of ["78", "x"]) expect(visible(await open({ entry }))).toContain("We can't find that wine");
    server.onRead = async () => { throw new TypeError("Failed to fetch"); };
    const page = await open();
    server.onRead = async (reply) => reply();
    await click(button(page, "Try again"));
    expect(page.querySelector("h1")!.textContent).toBe("Reserva");
  });

  it("lets a member add it with the chosen vintage, and opens its page", async () => {
    server.account = ADA;
    const page = await open({ entry: "77", vintage: "2016" });
    await click(button(page, "Add this wine"));
    expect(server.sent).toEqual([{ kind: "add_wine", wine: { catalog: "xwines", entryId: "77" }, vintage: 2016, notThese: [] }]);
    expect(router.push).toHaveBeenCalledWith(`/pilot/wines?id=${NEW}&edition=${Y2020}`);
  });

  it("shows pages with the same names before it adds another one", async () => {
    server.account = ADA;
    server.same = [row(3)];
    const page = await open();
    await click(button(page, "Add this wine"));
    expect(visible(page)).toContain("Is it one of these?");
    expect(router.push).not.toHaveBeenCalled();
    await click(button(page, "None of these, add it"));
    expect(server.sent[1]).toMatchObject({ notThese: [uuid(3)] });
    expect(router.push).toHaveBeenCalledTimes(1);
  });

  it("sends the same command under the same key after an answer that never came", async () => {
    server.account = ADA;
    const page = await open();
    server.onSend = async (reply) => { reply(); throw new TypeError("Failed to fetch"); };
    await click(button(page, "Add this wine"));
    server.onSend = async (reply) => reply();
    await click(button(page, "Try again"));
    expect(server.keys[1]).toBe(server.keys[0]);
    expect(router.push).toHaveBeenCalledTimes(1);
  });

  it("says why a wine wasn't added", async () => {
    server.account = ADA;
    const page = await open();
    server.onSend = async () => refusal("WINES_NOT_FOUND");
    await click(button(page, "Add this wine"));
    expect(page.querySelector("[role=alert]")).not.toBeNull();
    expect(router.push).not.toHaveBeenCalled();
  });
});
