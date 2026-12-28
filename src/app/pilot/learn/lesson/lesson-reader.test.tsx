import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { LearnRead } from "@/domains/pilot/learn/port";
import { cleanup, mount } from "@/test/render";

import { dayOf, wineLine } from "../learn-words";
import { ana, comeBack, content, estate, links, mo, press, pretendLearn, publish, run, settle, uuid, v2019, wine } from "../learn.test-helper";
import { LessonReader } from "./lesson-reader";
import LessonPage from "./page";

const router = vi.hoisted(() => ({ replace: () => undefined }));
vi.mock("next/navigation", () => ({ useRouter: () => router }));

let server: ReturnType<typeof pretendLearn>;
beforeEach(() => { server = pretendLearn(); });
afterEach(async () => {
  await cleanup();
  window.dispatchEvent(new Event("terroir:session-changed"));
  vi.unstubAllGlobals();
});

async function open(id: string | null) {
  const page = await mount(<LessonReader id={id} />);
  await settle();
  return page;
}
const heads = (page: Element, level: string) => [...page.querySelectorAll(level)].map((head) => head.textContent);
const part = (page: Element, title: string) => [...page.querySelectorAll("section")].find((one) => one.querySelector("h2")?.textContent === title);
const revise = (lessonId: string, note: string, expectedVersion = 1) =>
  run(server.learn, mo, { kind: "revise", lessonId, expectedVersion, note, content: content({ summary: `After ${note}` }) });

describe("a lesson", () => {
  it("shows its words, author, version, wines and sources under headings in order", async () => {
    const id = await publish(server.learn, {
      sections: [{ heading: "Fewer grapes", text: "One line.\n\nAnother <b>line</b>." }, { heading: "Deeper roots", text: "Down." }],
      sources: [{ title: "The Vine Growers' Handbook", by: "Example Press", url: "https://www.example.org/vines" }, { title: "A printed book", by: "A. Writer", url: null }],
      wines: [{ wineId: wine, editionId: v2019 }, { wineId: wine, editionId: null }],
    });
    const page = await open(id);
    expect(heads(page, "h1")).toEqual(["Why old vines matter"]);
    expect(heads(page, "h2")).toEqual(["Fewer grapes", "Deeper roots", "Wines in this lesson", "Sources"]);
    // Text and never HTML.
    expect(page.textContent).toContain("One line.\n\nAnother <b>line</b>.");
    expect(page.textContent).toContain("By Terroir");
    expect(page.textContent).toContain(`Version 1, published ${dayOf("2026-12-26T12:00:00Z")}`);
    const wines = part(page, "Wines in this lesson")!;
    expect(links(wines)).toEqual([`/pilot/wines?id=${wine}&edition=${v2019}`, `/pilot/wines?id=${wine}`]);
    expect([...wines.querySelectorAll("li")].map((line) => line.textContent)).toEqual(["Example Estate, Slope, 2019", "Example Estate, Slope"]);
    const [linked, printed] = [...part(page, "Sources")!.querySelectorAll("li")];
    expect(linked.querySelector("a")?.getAttribute("href")).toBe("https://www.example.org/vines");
    expect(linked.querySelector("a")?.getAttribute("rel")).toBe("noopener noreferrer");
    expect(linked.querySelector("a")?.getAttribute("target")).toBe("_blank");
    expect(linked.textContent).toBe("The Vine Growers' Handbook (opens in a new tab)Example Press, on example.org");
    expect(printed.querySelector("a")).toBeNull();
    expect(printed.textContent).toBe("A printed bookA. Writer");
  });

  it("marks a producer's lesson and says what that means", async () => {
    const page = await open(await publish(server.learn, {}, { kind: "producer", pageId: estate }));
    expect(page.querySelector("header")?.textContent).toContain("From a producer By Example EstateA producer wrote this lesson, not Terroir.");
  });

  it("lists what changed, newest first", async () => {
    // Day by day, so that the two dates differ.
    let time = Date.parse("2026-12-20T12:00:00Z");
    Object.assign(server.learn, { clock: () => (time += 86_400_000) });
    const id = await publish(server.learn);
    await revise(id, "The first change.");
    await revise(id, "The second change.", 2);
    const page = await open(id);
    const { value } = await server.learn.as(null).read({ view: "lesson", id }) as { value: LearnRead<"lesson"> };
    expect(value.publishedAt).not.toBe(value.changedAt);
    expect(page.querySelector("header")?.textContent).toContain(`After The second change.By TerroirVersion 3, changed ${dayOf(value.changedAt)}. First published ${dayOf(value.publishedAt)}`);
    expect([...part(page, "What changed")!.querySelectorAll("li bdi")].map((note) => note.textContent)).toEqual(["The second change.", "The first change."]);
  });

  it("lets someone signed in report it, and a visitor not", async () => {
    const id = await publish(server.learn);
    expect((await open(id)).querySelector('[aria-label="Report this lesson"]')).toBeNull();
    await cleanup();
    server.signedIn = ana;
    expect((await open(id)).querySelector('[aria-label="Report this lesson"]')).not.toBeNull();
  });
});

describe("no lesson", () => {
  it.each([["an id that is not there", uuid(999)], ["an address without an id", null]])("says the same for %s, with a way on", async (_, id) => {
    const page = await open(id);
    expect(heads(page, "h1")).toEqual(["Lesson"]);
    expect(page.querySelector('[role="alert"]')?.textContent).toBe("We can't find that lesson. It may have been removed.");
    expect(links(page)).toEqual(["/pilot/learn", "/pilot/learn"]);
    // Nobody pressed for this, so it takes the focus from nobody.
    expect(document.activeElement).toBe(document.body);
    expect(server.reads).toHaveLength(id === null ? 0 : 1);
  });

  it("takes the id from the address, and asks nothing about one that can't be an id", async () => {
    const id = await publish(server.learn);
    for (const [asked, title] of [[id.toUpperCase(), "Why old vines matter"], ["1' or", "Lesson"], [[id, id], "Lesson"]] as [string | string[], string][]) {
      const page = await mount(await LessonPage({ searchParams: Promise.resolve({ id: asked }) }));
      await settle();
      expect(heads(page, "h1")).toEqual([title]);
    }
    expect(server.reads).toHaveLength(1);
  });

  it("keeps the words on a weak connection, and takes them away once the lesson is gone", async () => {
    const id = await publish(server.learn);
    const page = await open(id);
    server.nextRead = ["lost"];
    await comeBack();
    expect(heads(page, "h1")).toEqual(["Why old vines matter"]);
    await press(page, "Try again");
    expect(document.activeElement).toBe(page.querySelector("h1"));
    server.nextRead = ["lost"];
    await comeBack();
    server.learn.hidden.add(id);
    await press(page, "Try again");
    expect(heads(page, "h1")).toEqual(["Lesson"]);
    expect(page.textContent).not.toContain("An old vine carries less.");
    expect(document.activeElement?.textContent).toBe("We can't find that lesson. It may have been removed.");
  });
});

it("writes a wine and a day in one line", () => {
  expect(wineLine({ producer: "Example Estate", name: "Slope", vintage: null })).toBe("Example Estate, Slope");
  expect(wineLine({ producer: "Example Estate", name: "Slope", vintage: "non_vintage" })).toBe("Example Estate, Slope, non-vintage");
  expect(dayOf("2026-12-26T23:30:00.000000Z", "en-GB", "Asia/Tokyo")).toBe("27 Dec 2026");
});
