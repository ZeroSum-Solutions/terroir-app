import { act, useEffect, useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { LESSON_LIMITS, type LearnRead } from "@/domains/pilot/learn/port";
import { MEMBER_ORIGIN } from "@/domains/pilot/wines/port";
import { cleanup, mount } from "@/test/render";

import { button, content, keepNothing, mo, press, pretendLearn, publish, settle, type, uuid, v2019, wine } from "../learn.test-helper";
import { LessonForm } from "./lesson-form";

vi.mock("next/navigation", () => ({ useRouter: () => ({ replace: vi.fn() }) }));

let server: ReturnType<typeof pretendLearn>;
const hill = uuid(61), origin = { ...MEMBER_ORIGIN, confidence: "low" as const };
const ADDED = "Example Estate, Slope, 2019";
/** A wine that only a catalog lists, until somebody adds its page. */
const terrace = uuid(62), terrace2020 = uuid(72), ENTRY = { catalog: "xwines", entryId: "7" }, LISTED = { producer: "Example Estate", name: "Terrace" };
let isListed: boolean;

beforeEach(() => {
  server = pretendLearn(mo);
  isListed = false;
  server.learn.wines.set(hill, { ...server.learn.wines.get(wine)!, name: "Hill", editions: {} });
  // A browser gives the focus back to what had it when the sheet opened. The pretend one of the tests doesn't.
  const { showModal, close } = HTMLDialogElement.prototype, had = new WeakMap<HTMLDialogElement, HTMLElement>();
  vi.spyOn(HTMLDialogElement.prototype, "showModal").mockImplementation(function (this: HTMLDialogElement) { had.set(this, document.activeElement as HTMLElement); showModal.call(this); });
  vi.spyOn(HTMLDialogElement.prototype, "close").mockImplementation(function (this: HTMLDialogElement) { close.call(this); had.get(this)?.focus(); });
  // Finding wines is the Wines lane's route. It knows the same wines.
  const { fetch } = globalThis;
  vi.stubGlobal("fetch", async (address: string, init?: RequestInit) => {
    const url = new URL(address, "http://test"), view = url.searchParams.get("view");
    if (url.pathname !== "/api/pilot/wines") return fetch(address, init);
    if (init?.body) {
      const { operationKey, command: { vintage } } = JSON.parse(init.body as string);
      server.learn.wines.set(terrace, { ...server.learn.wines.get(wine)!, ...LISTED, editions: { [terrace2020]: vintage } });
      return Response.json({ version: 1, operationKey, replayed: false, kind: "add_wine", result: { outcome: "added", wine: { wineId: terrace, editionId: terrace2020, ...LISTED, vintage, style: "red" } } });
    }
    const all = [...server.learn.wines].map(([wineId, { producer, name, editions }]) => ({ wineId, producer, name, editions }));
    const one = all.find(({ wineId }) => wineId === url.searchParams.get("id"));
    const about = { style: "red", country: null, region: null, years: null, fit: "exact" };
    const body = view === "find" ? { wines: [...all.map(({ wineId, producer, name }) => ({ from: "page", wineId, checked: false, origin, producer, name, ...about })), ...(isListed ? [{ from: "catalog", entry: ENTRY, ...LISTED, ...about }] : [])], next: null, catalogs: ["xwines"] }
      : view === "entry" ? { entry: ENTRY, wineId: null, ...LISTED, origin, facts: [], vintages: [{ vintage: 2020, rating: null }], catalog: { abv: null, body: null, acidity: null, dishes: [], rating: null } }
      : { wineId: one!.wineId, editionId: null, producer: one!.producer, name: one!.name, origin, checked: false, factsVersion: "a".repeat(64), facts: [], vintages: Object.entries(one!.editions).map(([editionId, vintage]) => ({ editionId, vintage, origin })) };
    return Response.json({ version: 1, accountId: mo, view, body });
  });
});
afterEach(async () => {
  await cleanup();
  sessionStorage.clear();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const sheet = () => document.querySelector<HTMLDialogElement>("dialog[open]");
const focused = () => document.activeElement?.textContent;
const rows = (page: Element) => [...page.querySelectorAll("form li")].map(({ textContent }) => textContent.replace(" (opens in a new tab)", ""));
const said = (page: Element) => [...page.querySelectorAll("form > [role=status]")].map(({ textContent }) => textContent).join("");

function Page({ lesson, state }: { lesson: LearnRead<"lesson"> | null; state: { shown: boolean; failed: boolean } }) {
  const [came, setCame] = useState("");
  return came ? <p>{came}</p> : <LessonForm accountId={mo} authors={[{ kind: "terroir" }]} lesson={lesson} right="yes" {...state} onPublished={({ kind, outcome }) => setCame(`${kind}: ${outcome}`)} onClose={setCame} />;
}
let setHere: (state: { shown: boolean; failed: boolean }) => void;
function Held({ lesson }: { lesson: LearnRead<"lesson"> | null }) {
  const [state, setState] = useState({ shown: true, failed: false });
  useEffect(() => { setHere = setState; }, []);
  return <Page lesson={lesson} state={state} />;
}
async function open(lessonId?: string) {
  const answer = lessonId && await server.learn.as(mo).read({ view: "lesson", id: lessonId });
  const page = await mount(<Held lesson={answer && answer.ok ? answer.value as LearnRead<"lesson"> : null} />);
  await settle();
  return page;
}
/** Opens the sheet, finds all wines and presses what is named, one after the other. */
async function choose(page: Element, ...names: string[]) {
  await press(page, "Add a wine");
  await type(sheet()!, "Producer, wine or year", "Example");
  await press(sheet()!, "Find wines");
  for (const name of names) {
    const one = [...sheet()!.querySelectorAll("button")].find(({ textContent }) => textContent.includes(name))!;
    await act(async () => one.click());
    await settle();
  }
}

describe("a wine for a lesson", () => {
  it("is found in a sheet, without publishing the lesson, and goes out with it", async () => {
    const page = await open();
    await type(page, "Title", "Why cork matters");
    await type(page, "What it is about, in one line", "What a cork does.");
    await type(page, "Heading", "Air");
    await type(page, "Text", "A little air gets in.");
    await type(page, "Title", "The Cork Book", 1);
    await type(page, "Who wrote or published it", "Example Press");
    await choose(page, "Slope", "2019");
    expect([sheet(), focused(), said(page), rows(page)]).toEqual([null, "Add a wine", `${ADDED} is in this lesson.`, [`${ADDED}Take off`]]);
    expect([server.sent, page.querySelector('form [role="alert"]')]).toEqual([[], null]);
    // One without vintages is chosen with the first press.
    await choose(page, "Hill");
    await press(page, "Publish");
    expect(server.sent.map(({ command }) => command)).toMatchObject([{ kind: "publish", content: { title: "Why cork matters", wines: [{ wineId: wine, editionId: v2019 }, { wineId: hill, editionId: null }] } }]);
    expect(page.textContent).toBe("publish: done");
  });

  it("is not put in twice, comes back when it was taken off, and is not marked as gone", async () => {
    const page = await open(await publish(server.learn, { wines: [{ wineId: wine, editionId: v2019 }] }));
    await choose(page, "Slope", "2019");
    expect(rows(page)).toEqual([`${ADDED}Take off`]);
    await press(page, "Take off");
    expect([rows(page), said(page)]).toEqual([[`${ADDED}Taken offPut back`], ""]);
    await choose(page, "Slope", "2019");
    await choose(page, "Slope", "Without a vintage");
    expect(rows(page)).toEqual([`${ADDED}Take off`, "Example Estate, SlopeTake off"]);
  });

  it("is kept in this tab with the other words", async () => {
    await choose(await open(), "Slope", "2019");
    await cleanup();
    expect(rows(await open())).toEqual([`${ADDED}Take off`]);
  });

  it("can be added up to as many as a lesson can have, and then goes on at the title", async () => {
    const many = Array.from({ length: LESSON_LIMITS.wines - 1 }, (_, n) => uuid(200 + n));
    for (const id of many) server.learn.wines.set(id, { ...server.learn.wines.get(hill)!, name: `Plot ${id.slice(-3)}` });
    const page = await open(await publish(server.learn, content({ wines: many.map((wineId) => ({ wineId, editionId: null })) })));
    await choose(page, "Hill");
    expect([rows(page).length, button(page, "Add a wine"), focused()]).toEqual([LESSON_LIMITS.wines, undefined, "Wines in this lesson"]);
    await press(page, "Take off");
    await choose(page, "Slope", "2019");
    expect([rows(page).at(-1), button(page, "Put back").disabled, focused()]).toEqual([`${ADDED}Take off`, true, "Wines in this lesson"]);
    await type(page, "What you changed", "Two wines.");
    await press(page, "Publish this version");
    expect(page.textContent).toBe("revise: done");
  });

  it.each([["nothing", false, ""], ["something", false, "This tab keeps what you typed."], ["something", true, "Open links in a new tab, because this device can’t keep what you typed."]])("says what becomes of the words when the wine has no page yet: %s typed, the device keeps nothing: %s", async (typed, full, says) => {
    if (full) keepNothing();
    server.learn.wines.clear();
    const page = await open();
    if (typed === "something") await type(page, "Title", "Why cork matters");
    await choose(page);
    const lines = [...sheet()!.querySelectorAll("p")].map(({ textContent }) => textContent);
    expect(lines.filter((line) => line.startsWith("You can add it yourself."))).toEqual([`You can add it yourself. Then come back here and choose it.${says && ` ${says}`}`]);
    expect(lines.join(" ")).not.toContain("undefined");
  });

  it("can come from a catalog, and gets its page before it goes into the lesson", async () => {
    keepNothing();
    isListed = true;
    const page = await open(await publish(server.learn));
    await type(page, "What you changed", "A wine.");
    await choose(page, "Terrace");
    expect([...sheet()!.querySelectorAll("p")].map(({ textContent }) => textContent)).toContain("Its catalog page says more about it. Open links in a new tab, because this device can’t keep what you typed.");
    const vintage = sheet()!.querySelector("select")!;
    await act(async () => { vintage.value = "2020"; vintage.dispatchEvent(new Event("change", { bubbles: true })); });
    await press(sheet()!, "Add this wine");
    expect([sheet(), rows(page), said(page)]).toEqual([null, ["Example Estate, Terrace, 2020Take off"], "Example Estate, Terrace, 2020 is in this lesson."]);
    await press(page, "Publish this version");
    expect(server.sent.map(({ command }) => command)).toMatchObject([{ kind: "revise", content: { wines: [{ wineId: terrace, editionId: terrace2020 }] } }]);
    expect(page.textContent).toBe("revise: done");
  });

  it("is read out again when the same one is chosen again", async () => {
    const page = await open();
    await choose(page, "Slope", "2019");
    await press(page, "Add a wine");
    expect(said(page)).toBe("");
  });

  it("leaves the lesson as it is when nothing is chosen", async () => {
    const page = await open();
    await press(page, "Add a wine");
    await act(async () => button(sheet()!, "Close").click());
    expect([sheet(), focused(), rows(page), server.sent]).toEqual([null, "Add a wine", [], []]);
  });

  it("keeps the sheet while the page asks who is here, and closes it for good when that fails", async () => {
    const page = await open();
    await press(page, "Add a wine");
    await type(sheet()!, "Producer, wine or year", "Example");
    for (const shown of [false, true]) {
      await act(async () => setHere({ shown, failed: false }));
      expect(sheet()?.closest("[hidden]") === null).toBe(shown);
    }
    expect(sheet()?.querySelector("input")?.value).toBe("Example");
    for (const shown of [false, true]) {
      await act(async () => setHere({ shown, failed: !shown }));
      expect(sheet()).toBeNull();
    }
  });
});
