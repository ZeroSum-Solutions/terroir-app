import { act } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { cleanup, mount } from "@/test/render";

import { ana, button, comeBack, content, estate, gate, holdReads, links, mo, press, pretendLearn, publish, publishMany, run, settle } from "./learn.test-helper";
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
    expect(page.querySelector("main")?.lastElementChild?.lastElementChild?.textContent).toBe("There are no lessons yet.Sign in to see the lessons you finished.Sign in");
  });

  it("reads on from the last row, once each, and puts the focus on the first new one", async () => {
    await publishMany(server.learn, 53);
    const page = await open();
    expect(titles(page)).toHaveLength(50);
    await press(page, "Show more lessons");
    expect(new Set(titles(page)).size).toBe(53);
    expect(document.activeElement?.textContent).toBe("Lesson 3");
    expect(button(page, "Show more lessons")).toBeUndefined();
    // A return to the tab reads as far down as the list was open.
    await comeBack();
    expect(titles(page)).toHaveLength(53);
  });

  it("keeps the rows when more of them could not be read, and tries the same again", async () => {
    await publishMany(server.learn, 51);
    const page = await open();
    server.nextRead = ["lost", "lost"];
    await press(page, "Show more lessons");
    expect(titles(page)).toHaveLength(50);
    expect(document.activeElement?.textContent).toBe("We couldn’t load this. Check the connection, then try again.");
    await press(page, "Try again");
    expect(document.activeElement).toBe(page.querySelector('[role="alert"]'));
    await press(page, "Try again");
    expect(titles(page)).toHaveLength(51);
    expect(document.activeElement?.textContent).toBe("Lesson 1");
  });

  it("stays at the last row for someone who came back to the tab before more of it was there", async () => {
    await publishMany(server.learn, 51);
    const page = await open();
    server.nextRead = [new Promise<null>(() => undefined)];
    await press(page, "Show more lessons");
    await comeBack();
    expect(titles(page)).toHaveLength(50);
    expect(document.activeElement?.textContent).toBe("Lesson 2");
    // Asking for more now would stop the read that says whose marks these are. The button keeps the focus meanwhile.
    const more = button(page, "Show more lessons");
    more.focus();
    server.nextRead = [new Promise<null>(() => undefined)];
    await comeBack();
    expect([document.activeElement, more.getAttribute("aria-disabled")]).toEqual([more, "true"]);
    const { length } = server.reads;
    await press(page, "Show more lessons");
    expect(server.reads).toHaveLength(length);
  });

  it("leaves the focus where the person went while more of it was coming", async () => {
    await publishMany(server.learn, 51);
    const page = await open();
    const { shut, open: arrive } = gate();
    server.nextRead = [shut.then(() => null)];
    await press(page, "Show more lessons");
    expect([button(page, "Show more lessons").disabled, button(page, "Show more lessons").getAttribute("aria-busy")]).toEqual([true, "true"]);
    const field = page.appendChild(document.createElement("input"));
    field.focus();
    await arrive();
    expect(titles(page)).toHaveLength(51);
    expect(document.activeElement).toBe(field);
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

  it.each([false, true])("moves someone who waits at a failed press to what came when the page tries again by itself, at the button: %s", async (atButton) => {
    await publishMany(server.learn, 53);
    for (const [again, last] of [[async () => { await act(async () => { window.dispatchEvent(new Event("online")); }); await settle(); }, "Lesson 3"], [comeBack, "Lesson 4"]] as const) {
      const page = await open();
      server.nextRead = ["lost"];
      await press(page, "Show more lessons");
      expect(document.activeElement?.textContent).toBe("We couldn’t load this. Check the connection, then try again.");
      if (atButton) button(page, "Try again").focus();
      await again();
      expect(document.activeElement?.textContent).toBe(last);
      await cleanup();
    }
    // Not someone who has gone elsewhere since.
    const page = await open();
    server.nextRead = ["lost"];
    await press(page, "Show more lessons");
    (document.activeElement as HTMLElement).blur();
    await act(async () => { window.dispatchEvent(new Event("online")); });
    await settle();
    expect(titles(page)).toHaveLength(53);
    expect(document.activeElement).toBe(document.body);
  });

  it("goes on after the rows they had also for someone who comes to the button only once it failed again", async () => {
    await publishMany(server.learn, 53);
    const page = await open();
    server.nextRead = ["lost", "lost"];
    await press(page, "Show more lessons");
    (document.activeElement as HTMLElement).blur();
    const connect = async () => { await act(async () => { window.dispatchEvent(new Event("online")); }); await settle(); };
    await connect();
    button(page, "Try again").focus();
    await comeBack();
    expect(document.activeElement?.textContent).toBe("Lesson 4");
  });

  it("moves someone at the button also when they had pressed for nothing", async () => {
    await publishMany(server.learn, 3);
    server.nextRead = ["lost"];
    const page = await open();
    for (const again of [async () => { await act(async () => { window.dispatchEvent(new Event("online")); }); await settle(); }, comeBack]) {
      button(page, "Try again").focus();
      await again();
      expect(document.activeElement?.textContent).toBe("Lesson 3");
      server.nextRead = ["lost"];
      await comeBack();
    }
  });

  it("leaves someone alone who is at what another part of the page says", async () => {
    server.signedIn = ana;
    await publishMany(server.learn, 53);
    const page = await open(), list = page.querySelector("section")!;
    server.nextRead = ["lost"];
    await press(page, "Show more lessons");
    await press(page, "Try again");
    server.lost = ["finished"];
    await press(page, "Lessons you finished");
    button(list, "Try again").focus();
    const answer = holdReads("finished");
    await comeBack();
    await answer.open();
    expect(document.activeElement).toBe(list.querySelector("[role=alert]"));
  });

  it("brings the whole page back with one press after a return to the tab that got no answer", async () => {
    server.signedIn = ana;
    await run(server.learn, ana, { kind: "finish", lessonId: await publish(server.learn), version: 1 });
    const page = await open();
    await press(page, "Lessons you finished");
    server.lost = ["lessons", "finished"];
    await comeBack();
    expect(page.querySelectorAll("section [inert]")).toHaveLength(1);
    // The reason stands outside what is hidden, and once for the whole page.
    expect([...page.querySelectorAll('[role="alert"]')].map((line) => line.closest("[inert]"))).toEqual([null]);
    server.lost = [];
    await press(page, "Try again");
    expect(page.querySelector("[inert], .invisible, [role=alert]")).toBeNull();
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
    // Their own list needs no age answer, and stays open while it is asked again who is here.
    await press(page, "Lessons you finished");
    expect(page.textContent).toContain("There is nothing on this list.");
    const { shut, open: arrive } = gate();
    server.nextRead = [shut.then(() => null), shut.then(() => null), "lost", "lost"];
    const row = button(page, "Lessons you finished");
    await comeBack();
    expect(button(page, "Lessons you finished")).toBe(row);
    await arrive();
    await comeBack();
    expect(button(page, "Lessons you finished")).toBe(row);
    expect(row.getAttribute("aria-expanded")).toBe("true");
  });

  it("closes nothing for someone who is still signed in when one check says otherwise", async () => {
    server.signedIn = ana;
    const page = await open();
    await press(page, "Lessons you finished");
    server.nextRead = [Response.json({ message: "Sign in again." }, { status: 401 })];
    await comeBack();
    expect(button(page, "Lessons you finished").getAttribute("aria-expanded")).toBe("true");
    expect(page.querySelector("[role=alert]")).toBeNull();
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
    expect(links(page).at(-1)).toMatch(/^\/login\?next=/);
    expect(lessonsRead()).toHaveLength(3);
    // Refused twice in a row, it stops and offers to sign in.
    server.nextRead = [ended(), ended()];
    await comeBack();
    expect(lessonsRead()).toHaveLength(5);
    expect(titles(page)).toEqual([]);
    expect(links(page)).toHaveLength(1);
  });

  it("asks the whole page once more when it is their own list that finds the sign-in ended", async () => {
    server.signedIn = ana;
    await run(server.learn, ana, { kind: "finish", lessonId: await publish(server.learn), version: 1 });
    const page = await open();
    server.signedIn = null;
    await press(page, "Lessons you finished");
    expect(page.querySelector("li")?.textContent).not.toContain("Finished");
    expect(button(page, "Lessons you finished")).toBeUndefined();
    expect(links(page).at(-1)).toMatch(/^\/login\?next=/);
    expect(server.reads.length).toBeLessThan(9);
  });

  it("says nothing about saving when a read is refused", async () => {
    await publishMany(server.learn, 51);
    const page = await open();
    server.nextRead = [Response.json({ code: "LEARN_REQUEST_INVALID", message: "x" }, { status: 400 })];
    await press(page, "Show more lessons");
    expect(page.querySelector("[role=alert]")?.textContent).toBe("Something in this request isn't right.");
    // It goes with everything on the page, and so does what the next press reads.
    expect(titles(page)).toEqual([]);
    await press(page, "Try again");
    expect(titles(page)).toHaveLength(50);
    expect(document.activeElement?.textContent).toBe("Lesson 51");
  });

  it("says that the part is not ready, without a button that can't help", async () => {
    server.nextRead = [Response.json({ code: "not_ready", message: "x" }, { status: 503 })];
    const page = await open();
    expect(page.textContent).toBe("This part of Terroir is not ready yet.");
  });

  it("starts the list again for someone who signed out before they asked for more of it", async () => {
    server.signedIn = ana;
    const ids = await publishMany(server.learn, 51);
    await run(server.learn, ana, { kind: "finish", lessonId: ids[50], version: 1 });
    const page = await open();
    server.signedIn = null;
    await press(page, "Show more lessons");
    expect(titles(page)[0]).toBe("Lesson 51");
    expect(page.textContent).not.toContain("Finished");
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
