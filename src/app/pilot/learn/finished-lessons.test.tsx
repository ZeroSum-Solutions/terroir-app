import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { cleanup, mount } from "@/test/render";

import { ana, button, comeBack, content, estate, focusedWords, mo, press, pretendLearn, publish, publishMany, run, settle } from "./learn.test-helper";
import { LessonList } from "./lesson-list";

const router = vi.hoisted(() => ({ replace: () => undefined }));
vi.mock("next/navigation", () => ({ useRouter: () => router }));

let server: ReturnType<typeof pretendLearn>;
beforeEach(() => { server = pretendLearn(ana); });
afterEach(async () => {
  await cleanup();
  window.dispatchEvent(new Event("terroir:session-changed"));
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

async function open() {
  const page = await mount(<LessonList />);
  await settle();
  return page;
}
const finish = (lessonId: string, version = 1) => run(server.learn, ana, { kind: "finish", lessonId, version });
const revise = (lessonId: string) => run(server.learn, mo, { kind: "revise", lessonId, expectedVersion: 1, note: "It is shorter.", content: content({ title: "Old vines" }) });
async function openFinished() {
  const page = await open();
  await press(page, "Lessons you finished");
  return page.querySelector("section")!;
}

describe("the marks on the list", () => {
  it("shows what this person finished and what changed since, and nothing on the rest", async () => {
    const [changed, done] = [await publish(server.learn), await publish(server.learn, { title: "Second" })];
    await publish(server.learn, { title: "Third" });
    await finish(changed);
    await finish(done);
    await revise(changed);
    const rows = [...(await open()).querySelectorAll("li")].map((row) => row.lastElementChild?.textContent);
    expect(rows[0]).toContain("By Terroir");
    expect(rows.slice(1)).toEqual(["Finished", "Changed since you finished it"]);
  });

  it("hides them while the server is asked again who is here", async () => {
    await finish(await publish(server.learn));
    const page = await open();
    const mark = page.querySelector("li")!.lastElementChild!;
    expect(mark.className).not.toContain("invisible");
    server.nextRead = ["lost"];
    await comeBack();
    expect(page.querySelector("li")!.lastElementChild!.className).toContain("invisible");
    expect(page.querySelector("h2")?.textContent).toBe("Why old vines matter");
  });
});

describe("lessons you finished", () => {
  it("is not there for a visitor, and is read only once it is opened", async () => {
    await open();
    expect(server.reads).not.toContain("?view=finished");
    await cleanup();
    window.dispatchEvent(new Event("terroir:session-changed"));
    server.signedIn = null;
    expect(button(await open(), "Lessons you finished")).toBeUndefined();
  });

  it("lists them latest first, with the ones that changed or are gone", async () => {
    const [first, second] = [await publish(server.learn), await publish(server.learn, { title: "Second" })];
    const third = await publish(server.learn, { title: "Third" }, { kind: "producer", pageId: estate });
    for (const id of [first, second, third]) await finish(id);
    await revise(first);
    server.learn.hidden.add(second);
    const rows = [...(await openFinished()).querySelectorAll("li")];
    expect(rows.map((row) => row.firstElementChild?.textContent)).toEqual(["Third", "A lesson that was taken down", "Old vines"]);
    expect(rows.map((row) => row.textContent?.includes("It changed since then"))).toEqual([false, false, true]);
    expect(rows.map((row) => row.textContent?.includes("From a producer By Example Estate"))).toEqual([true, false, false]);
    expect(rows[1].querySelector("a")).toBeNull();
    expect(rows[2].querySelector("a")?.getAttribute("href")).toBe(`/pilot/learn/lesson?id=${first}`);
  });

  it("takes a lesson that is gone off the list", async () => {
    const id = await publish(server.learn);
    await finish(id);
    server.learn.hidden.add(id);
    const list = await openFinished();
    server.loseNext = true;
    await press(list, "Take off the list");
    expect(list.querySelector('[role="alert"]')?.textContent).toContain("we don’t know if this was saved");
    const focused = focusedWords();
    await press(list, "Take off the list");
    expect(server.sent.at(-1)?.command).toEqual({ kind: "unfinish", lessonId: id });
    // An old key would bring back the old answer, whatever has changed since on another device.
    expect(server.sent[1].operationKey).not.toBe(server.sent[0].operationKey);
    expect(list.querySelectorAll("li")).toHaveLength(0);
    expect(focused.at(-1)).toBe("Taken off your list.");
    expect(document.activeElement?.textContent).toBe("Taken off your list.");
  });

  it("asks for nothing any more after a lost answer, once a newer read says that it is gone", async () => {
    const id = await publish(server.learn);
    await finish(id);
    server.learn.hidden.add(id);
    const list = await openFinished();
    server.loseNext = true;
    await press(list, "Take off the list");
    await comeBack();
    expect(list.querySelector('[role="alert"]')).toBeNull();
    expect(list.querySelector('[role="status"]')?.textContent).toBe("Taken off your list.");
    expect(document.activeElement?.textContent).toBe("Taken off your list.");
  });

  it("doesn't say that one is off the list when it only slid off the first fifty", async () => {
    const ids = await publishMany(server.learn, 53);
    for (const id of ids.slice(0, 52)) await finish(id);
    // The last of the fifty that are shown.
    server.learn.hidden.add(ids[2]);
    const list = await openFinished();
    server.turnAway = new Response(null, { status: 500 });
    await press(list, "Take off the list");
    await finish(ids[52]);
    await comeBack();
    expect(button(list, "Take off the list")).toBeUndefined();
    expect(list.querySelector('[role="status"]')?.textContent).toBe("");
    expect(list.querySelector('[role="alert"]')?.textContent).toContain("we don’t know if this was saved");
    await press(list, "Show earlier ones");
    expect(button(list, "Take off the list")).toBeDefined();
  });

  it("says which one each button is about", async () => {
    const id = await publish(server.learn);
    await finish(id);
    server.learn.hidden.add(id);
    const list = await openFinished();
    expect(document.getElementById(button(list, "Take off the list").getAttribute("aria-describedby")!)?.textContent).toMatch(/^Finished /);
  });

  it("says why when showing earlier ones is refused", async () => {
    for (const id of await publishMany(server.learn, 51)) await finish(id);
    const list = await openFinished();
    server.nextRead = [Response.json({ code: "SETUP_ACTOR_DISABLED", message: "This account is turned off." }, { status: 403 })];
    await press(list, "Show earlier ones");
    expect(list.querySelectorAll("li")).toHaveLength(0);
    expect([...list.querySelectorAll('[role="alert"]')].map((line) => [line.textContent, line.closest("[inert]")])).toEqual([["This account is turned off.", null]]);
    expect(document.activeElement?.textContent).toBe("This account is turned off.");
  });

  it("shows earlier ones after the first fifty, and goes on at the first of them", async () => {
    for (const id of await publishMany(server.learn, 52)) await finish(id);
    const list = await openFinished();
    await press(list, "Show earlier ones");
    expect(list.querySelectorAll("li")).toHaveLength(52);
    expect(document.activeElement?.textContent).toBe("Lesson 2");
  });

  it("says so when there are none, and is out of sight while it is not known who is here", async () => {
    const list = await openFinished();
    expect(list.textContent).toContain("You haven’t finished a lesson yet.");
    server.lost = ["lessons", "finished"];
    await comeBack();
    expect(list.querySelector(".invisible[inert]")?.textContent).toContain("You haven’t finished a lesson yet.");
  });

  it("says where to join when this account has no profile", async () => {
    server.learn.members.delete(ana);
    expect((await openFinished()).querySelector("a")?.getAttribute("href")).toBe("/pilot/people/join");
  });
});
