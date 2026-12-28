import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { cleanup, mount } from "@/test/render";

import { ana, button, comeBack, estate, gate, links, press, pretendLearn, publish, publishMany, run, settle, uuid, v2019, wine } from "./learn.test-helper";
import { WinePanel } from "./wine-panel";

const router = vi.hoisted(() => ({ replace: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => router }));

let server: ReturnType<typeof pretendLearn>;
beforeEach(() => { server = pretendLearn(ana); });
afterEach(async () => {
  await cleanup();
  window.dispatchEvent(new Event("terroir:session-changed"));
  vi.unstubAllGlobals();
});

async function open(editionId: string | null = null) {
  const page = await mount(<WinePanel wineId={wine} editionId={editionId} accountId={ana} />);
  await settle();
  return page;
}
const about = (title: string, editionId: string | null = null) => publish(server.learn, { title, wines: [{ wineId: wine, editionId }] });
const titles = (page: Element) => [...page.querySelectorAll("li a")].map((link) => link.textContent);

describe("lessons on a wine page", () => {
  it("lists those that name the wine or the chosen vintage, with the author and what this person finished", async () => {
    server.learn.wines.get(wine)!.editions[uuid(71)] = 2020;
    const id = await about("About the slope");
    await about("About 2019", v2019);
    await publish(server.learn, { title: "About no wine" });
    await publish(server.learn, { title: "By the estate", wines: [{ wineId: wine, editionId: null }] }, { kind: "producer", pageId: estate });
    await run(server.learn, ana, { kind: "finish", lessonId: id, version: 1 });
    const page = await open();
    expect(page.querySelector("h2")?.textContent).toBe("Lessons");
    expect(titles(page)).toEqual(["By the estate", "About 2019", "About the slope"]);
    expect([...page.querySelectorAll("li p")].map((line) => line.textContent)).toEqual(["From a producer By Example Estate", "By Terroir", "By Terroir. Finished"]);
    expect(links(page).at(-1)).toBe(`/pilot/learn/lesson?id=${id}`);
    server.nextRead = ["lost"];
    await comeBack();
    expect(page.querySelector("li .invisible")?.textContent).toBe(". Finished");
    await cleanup();
    expect(titles(await open(uuid(71)))).toEqual(["By the estate", "About the slope"]);
  });

  it("shows three and then the rest", async () => {
    for (const title of ["One", "Two", "Three", "Four"]) await about(title);
    const page = await open();
    expect(titles(page)).toEqual(["Four", "Three", "Two"]);
    await press(page, "Show more lessons");
    expect(titles(page)).toEqual(["Four", "Three", "Two", "One"]);
    expect(page.querySelector("button")).toBeNull();
    expect(document.activeElement?.textContent).toBe("One");
    await cleanup();
    await publishMany(server.learn, 48, { wines: [{ wineId: wine, editionId: null }] });
    const long = await open();
    await press(long, "Show more lessons");
    await press(long, "Show more lessons");
    expect(titles(long)).toHaveLength(52);
  });

  it("is not there without lessons, and leaves it to the page to say what else is missing", async () => {
    expect((await open()).innerHTML).toBe("");
    for (const code of ["not_ready", "age_needed", "PEOPLE_AGE_NEEDED"]) {
      server.nextRead = [Response.json({ code }, { status: 403 })];
      expect((await open()).innerHTML).toBe("");
    }
    expect(router.replace).not.toHaveBeenCalled();
  });

  it("tells someone who had it read again what came of it, also that there are none", async () => {
    server.nextRead = ["lost"];
    const page = await open(), answer = gate();
    server.nextRead = [answer.shut.then(() => null)];
    await press(page, "Try again");
    expect(page.textContent).toBe("LessonsLoading lessons…");
    await answer.open();
    expect(page.textContent).toBe("LessonsThere are no lessons about this wine yet.");
    expect(document.activeElement?.textContent).toBe("There are no lessons about this wine yet.");
    server.nextRead = [Response.json({ code: "not_ready" }, { status: 503 })];
    await comeBack();
    expect(page.innerHTML).toBe("");
  });

  it("tells that also someone who is at the button when it is read again by itself", async () => {
    server.nextRead = ["lost"];
    const page = await open();
    button(page, "Try again").focus();
    await comeBack();
    expect(document.activeElement?.textContent).toBe("There are no lessons about this wine yet.");
  });

  it("speaks of the chosen vintage only when there are none about it", async () => {
    server.learn.wines.get(wine)!.editions[uuid(71)] = 2020;
    await about("About 2020", uuid(71));
    server.nextRead = ["lost"];
    const page = await open(v2019);
    await press(page, "Try again");
    expect(page.textContent).toBe("LessonsThere are no lessons about this vintage yet.");
  });

  it("says when they could not be read, and tries again", async () => {
    await about("About the slope");
    server.nextRead = ["lost"];
    const page = await open();
    expect(page.querySelector('[role="alert"]')?.textContent).toBe("We couldn’t load this. Check the connection, then try again.");
    await press(page, "Try again");
    expect(document.activeElement?.textContent).toBe("About the slope");
    // What is there stays when it can't be read again.
    server.nextRead = ["lost"];
    await comeBack();
    expect(titles(page)).toEqual(["About the slope"]);
    expect(page.querySelector('[role="alert"]')).not.toBeNull();
  });
});
