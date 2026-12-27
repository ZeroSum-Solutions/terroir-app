import { act } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { cleanup, mount } from "@/test/render";

import { ana, comeBack, content, estate, links, mo, press, pretendLearn, publish, run, settle } from "./learn.test-helper";
import { dayOf } from "./learn-words";
import { LessonList } from "./lesson-list";
import LearnPage from "./page";

const router = vi.hoisted(() => ({ replace: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => router }));

let server: ReturnType<typeof pretendLearn>;
beforeEach(() => { server = pretendLearn(); router.replace.mockClear(); });
afterEach(async () => {
  await cleanup();
  // The page remembers whose it was.
  window.dispatchEvent(new Event("terroir:session-changed"));
  vi.unstubAllGlobals();
});

async function open() {
  const page = await mount(<LessonList />);
  await settle();
  return page;
}
const lessonsRead = () => server.reads.filter((read) => read === "?view=lessons");
const titles = (page: Element) => [...page.querySelectorAll("li h2")].map((title) => title.textContent);

describe("the list of lessons", () => {
  it("shows a visitor every lesson, newest first, with who wrote it", async () => {
    const ours = await publish(server.learn);
    await publish(server.learn, { title: "Our slope" }, { kind: "producer", pageId: estate });
    const page = await open();
    expect(titles(page)).toEqual(["Our slope", "Why old vines matter"]);
    const [theirs, terroirs] = [...page.querySelectorAll("li")];
    expect(theirs.textContent).toContain("From a producer By Example Estate");
    expect(terroirs.textContent).toContain(`What age does to a vine.By Terroir. ${dayOf("2026-12-26T12:00:01.000000Z")}`);
    expect(terroirs.textContent).not.toContain("From a producer");
    expect(terroirs.querySelector("a")?.getAttribute("href")).toBe(`/pilot/learn/lesson?id=${ours}`);
  });

  it("says so when there are none", async () => {
    const page = await mount(<LearnPage />);
    await settle();
    expect(page.querySelector("main")?.lastElementChild?.lastElementChild?.textContent).toBe("There are no lessons yet.");
  });

  it("goes on at what came for someone who tried the whole list again, and moves nobody who didn't", async () => {
    server.nextRead = ["lost", "lost"];
    const page = await open();
    expect(document.activeElement).toBe(document.body);
    await press(page, "Try again");
    expect(document.activeElement).toBe(page.querySelector('[role="alert"]'));
    await press(page, "Try again");
    expect(document.activeElement?.textContent).toBe("There are no lessons yet.");
    await publish(server.learn);
    server.nextRead = ["lost"];
    await comeBack();
    await press(page, "Try again");
    expect(document.activeElement?.textContent).toBe("Why old vines matter");
    (document.activeElement as HTMLElement).blur();
    await comeBack();
    expect(document.activeElement).toBe(document.body);
  });

  it("reads it again by itself once the connection is back", async () => {
    await publish(server.learn);
    server.nextRead = [new Response("", { status: 500 })];
    const page = await open();
    expect(page.querySelector('[role="alert"]')?.textContent).toBe("We couldn’t load this. Check the connection, then try again.");
    await act(async () => { window.dispatchEvent(new Event("online")); });
    await settle();
    expect(titles(page)).toEqual(["Why old vines matter"]);
  });
});

describe("the marks on the list", () => {
  beforeEach(() => { server.signedIn = ana; });
  const finish = (lessonId: string) => run(server.learn, ana, { kind: "finish", lessonId, version: 1 });

  it("shows what this person finished and what changed since, and nothing on the rest", async () => {
    const [changed, done] = [await publish(server.learn), await publish(server.learn, { title: "Second" })];
    await publish(server.learn, { title: "Third" });
    await finish(changed);
    await finish(done);
    await run(server.learn, mo, { kind: "revise", lessonId: changed, expectedVersion: 1, note: "It is shorter.", content: content({ title: "Old vines" }) });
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

describe("who is reading", () => {
  it("sends a visitor to the age page, which comes back here", async () => {
    window.history.replaceState(null, "", "/pilot/learn");
    server.nextRead = [Response.json({ code: "age_needed", message: "Confirm." }, { status: 403 })];
    const page = await open();
    expect(router.replace).toHaveBeenCalledWith("/pilot/age?next=%2Fpilot%2Flearn");
    expect(page.querySelector('[role="alert"]')).toBeNull();
  });

  it("shows a member whose age answer is missing where to give it", async () => {
    server.signedIn = ana;
    server.learn.members.get(ana)!.ageConfirmed = false;
    const page = await open();
    expect(links(page)).toEqual(["/pilot/people/me"]);
    expect(page.querySelector('[role="alert"]')?.textContent).toBe("From the server.");
  });

  it("asks once more who is here when a sign-in has ended, and shows nobody's marks after that", async () => {
    server.signedIn = ana;
    await run(server.learn, ana, { kind: "finish", lessonId: await publish(server.learn), version: 1 });
    const page = await open();
    expect(page.querySelector("li")?.textContent).toContain("Finished");
    server.signedIn = null;
    const ended = () => Response.json({ message: "Sign in again." }, { status: 401 });
    server.nextRead = [ended()];
    await comeBack();
    expect(page.querySelector("li")?.textContent).not.toContain("Finished");
    expect(lessonsRead()).toHaveLength(3);
    // Refused twice in a row, it stops and offers to sign in.
    server.nextRead = [ended(), ended()];
    await comeBack();
    expect(lessonsRead()).toHaveLength(5);
    expect(titles(page)).toEqual([]);
    expect(links(page)).toHaveLength(1);
  });

  it("says that the part is not ready, without a button that can't help", async () => {
    server.nextRead = [Response.json({ code: "not_ready", message: "x" }, { status: 503 })];
    const page = await open();
    expect(page.textContent).toBe("This part of Terroir is not ready yet.");
  });

  it("starts over when someone else signs in", async () => {
    await publish(server.learn);
    const page = await open();
    server.nextRead = [new Promise<null>(() => undefined)];
    await act(async () => { window.dispatchEvent(new Event("terroir:session-changed")); });
    expect(titles(page)).toEqual([]);
    expect(page.textContent).toBe("Loading lessons…");
  });
});
