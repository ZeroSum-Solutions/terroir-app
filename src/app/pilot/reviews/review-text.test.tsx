import { readFileSync } from "node:fs";
import { join } from "node:path";
import { act } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { cleanup, mount } from "@/test/render";

import { PersonPanel } from "./person-panel";
import { ReviewText } from "./review-text";
import styles from "./reviews.module.css";
import { ana, bo, button, fill, memberOf, press, pretendReviews, settle, stars, wine, type Server } from "./reviews.test-helper";
import { WinePanel } from "./wine-panel";

vi.mock("next/navigation", () => ({ useRouter: () => ({ replace: vi.fn(), push: vi.fn() }) }));

const SHORT = "Cherry.", LONG = `Start${"\n".repeat(900)}end`;
/** How many lines fit before the words are cut. No layout here: a line is 24 px high, and a line break makes one. */
let room = 30;
let sizes: (() => void)[] = [];
const words = (page: Element, text: string) => [...page.querySelectorAll<HTMLElement>("p[dir=auto]")].find((one) => one.textContent === text)!;
const isCut = (page: Element, text: string) => words(page, text).classList.contains(styles.start);
const linesOf = (box: Element) => (box.textContent ?? "").split("\n").length;
/** As the browser does when a box gets its first size, or another one. */
const resize = () => act(async () => { for (const tell of sizes) tell(); });

beforeEach(() => {
  room = 30;
  sizes = [];
  vi.stubGlobal("ResizeObserver", class {
    private tell: (() => void) | null = null;
    constructor(private readonly told: () => void) {}
    observe() { this.tell = () => this.told(); sizes = [...sizes, this.tell]; }
    disconnect() { sizes = sizes.filter((tell) => tell !== this.tell); }
  });
  vi.spyOn(Element.prototype, "scrollHeight", "get").mockImplementation(function (this: Element) { return linesOf(this) * 24; });
  vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockImplementation(function (this: Element) {
    return (this.classList.contains(styles.start) ? Math.min(linesOf(this), room) : linesOf(this)) * 24;
  });
});
afterEach(async () => {
  await cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("what somebody typed", () => {
  it("has no button when all of it shows", async () => {
    const page = await mount(<ReviewText text={SHORT} className="text-body" />);
    await resize();
    expect(page.querySelector("button")).toBeNull();
  });

  it("starts with its first lines, and a button opens the rest and closes it again", async () => {
    const page = await mount(<ReviewText text={LONG} className="text-body" />);
    expect(page.querySelector("button")).toBeNull();
    await resize();
    expect(isCut(page, LONG)).toBe(true);
    await press(page, "Show all");
    expect(isCut(page, LONG)).toBe(false);
    expect(document.activeElement?.textContent).toBe("Show less");
    await press(page, "Show less");
    expect(isCut(page, LONG)).toBe(true);
    expect(document.activeElement?.textContent).toBe("Show all");
  });

  it("brings its button back into view after closing, and leaves the page alone when it is there", async () => {
    const shown = vi.fn();
    Element.prototype.scrollIntoView = shown;
    const page = await mount(<ReviewText text={LONG} className="text-body" />);
    await resize();
    const place = vi.spyOn(Element.prototype, "getBoundingClientRect");
    for (const [top, times] of [[100, 0], [-14_000, 1], [window.innerHeight - 20, 2]]) {
      place.mockReturnValue({ top, bottom: top + 44 } as DOMRect);
      await press(page, "Show all");
      await press(page, "Show less");
      expect(shown, String(top)).toHaveBeenCalledTimes(times);
    }
    expect(shown.mock.contexts[0]).toBe(button(page, "Show all"));
    Reflect.deleteProperty(Element.prototype, "scrollIntoView");
  });

  it("stays at the line that the reader was on when it opens", async () => {
    const page = await mount(<ReviewText text={LONG} className="text-body" />), went = vi.spyOn(window, "scrollTo").mockImplementation(() => undefined);
    await resize();
    // As Chromium does it: once the lines are there, the page has moved by them.
    vi.spyOn(window, "scrollY", "get").mockImplementation(() => (isCut(page, LONG) ? 500 : 23_540));
    await press(page, "Show all");
    expect(went.mock.calls).toEqual([[0, 500]]);
    await press(page, "Show less");
    expect(went).toHaveBeenCalledTimes(1);
  });

  it("finds out again when a font arrives, and stops asking once it is gone", async () => {
    const fonts = new EventTarget(), left = vi.spyOn(fonts, "removeEventListener");
    Object.defineProperty(document, "fonts", { value: fonts, configurable: true });
    room = 1000;
    const page = await mount(<ReviewText text={LONG} className="text-body" />);
    await resize();
    expect(page.querySelector("button")).toBeNull();
    room = 30;
    await act(async () => { fonts.dispatchEvent(new Event("loadingdone")); });
    expect(button(page, "Show all")).toBeTruthy();
    await cleanup();
    expect([sizes.length, left.mock.calls.length]).toEqual([0, 1]);
    Reflect.deleteProperty(document, "fonts");
  });

  it("is cut by the style: no more than 30 lines, and nothing over the edge", () => {
    const css = readFileSync(join(__dirname, "reviews.module.css"), "utf8"), rule = (name: string) => new RegExp(`^\\.${name} \\{(.*)\\}$`, "m").exec(css)?.[1];
    expect(rule("start")).toContain("-webkit-line-clamp: 30;");
    expect(rule("start")).toContain("display: -webkit-box;");
    expect(rule("words")).toContain("overflow: hidden;");
  });

  it("keeps the button that was pressed, also when there is room for all of it since", async () => {
    const page = await mount(<ReviewText text={LONG} className="text-body" />);
    await resize();
    await press(page, "Show all");
    room = 1000;
    await press(page, "Show less");
    await resize();
    expect(document.activeElement?.textContent).toBe("Show all");
  });

  it("finds out again when the width changes", async () => {
    const page = await mount(<ReviewText text={LONG} className="text-body" />);
    await resize();
    expect(button(page, "Show all")).toBeTruthy();
    room = 1000;
    await resize();
    expect(page.querySelector("button")).toBeNull();
  });
});

describe("a long review", () => {
  let server: Server;
  beforeEach(() => { server = pretendReviews(); });
  afterEach(() => { window.dispatchEvent(new Event("terroir:session-changed")); });
  const open = async (page: Promise<HTMLElement>) => { const shown = await page; await settle(); await resize(); return shown; };

  it("is cut in the list of a wine and on its writer's page", async () => {
    await server.write(bo, stars(8, { text: LONG }));
    for (const panel of [<WinePanel key="wine" wineId={wine} editionId={null} accountId={null} />, <PersonPanel key="person" memberId={memberOf(bo)} isMe={false} accountId={null} />]) {
      server.signedIn = null;
      const page = await open(mount(panel));
      expect(isCut(page, LONG)).toBe(true);
      await press(page, "Show all");
      expect(isCut(page, LONG)).toBe(false);
      await cleanup();
    }
  });

  it("is cut in one's own review and its earlier versions, each for itself", async () => {
    const older = `Young${"\n".repeat(900)}wine`;
    await server.write(ana, stars(6, { text: older }));
    await server.write(ana, stars(8, { text: LONG }));
    const page = await open(mount(<WinePanel wineId={wine} editionId={null} accountId={ana} />));
    expect([isCut(page, LONG), isCut(page, older)]).toEqual([true, true]);
    await act(async () => [...page.querySelectorAll("details button")].find((one) => one.textContent === "Show all")!.dispatchEvent(new MouseEvent("click", { bubbles: true })));
    expect([isCut(page, LONG), isCut(page, older)]).toEqual([true, false]);
  });

  it("starts cut again when its writer changed it meanwhile", async () => {
    await server.write(bo, stars(8, { text: LONG }));
    const page = await open(mount(<WinePanel wineId={wine} editionId={null} accountId={ana} />));
    await press(page, "Show all");
    await server.write(bo, stars(8, { text: `${LONG}.` }));
    // The list is read again after one's own is saved.
    await press(page, "Write a review");
    await fill(page, "Your stars", "8");
    await fill(page, "Everyone", "");
    await press(page, "Save review");
    expect(isCut(page, `${LONG}.`)).toBe(true);
  });
});
