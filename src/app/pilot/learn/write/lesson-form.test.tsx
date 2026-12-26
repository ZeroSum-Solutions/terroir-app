import { act } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { requestWorkspaceNavigation } from "@/lib/pilot/navigation-events";
import { cleanup, mount } from "@/test/render";

import { ana, button, comeBack, estate, fields, focusedWords, gate, links, mo, press, pretendLearn, readable, run, settle, type } from "../learn.test-helper";
import { LessonList } from "../lesson-list";

const router = vi.hoisted(() => ({ replace: vi.fn(), push: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => router }));

let server: ReturnType<typeof pretendLearn>;
beforeEach(() => { server = pretendLearn(mo); router.push.mockClear(); router.replace.mockClear(); });
afterEach(async () => {
  await cleanup();
  sessionStorage.clear();
  window.dispatchEvent(new Event("terroir:session-changed"));
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

async function open() {
  const shown = await mount(<LessonList />);
  await settle();
  return shown;
}
/** Picks whom the lesson is from. */
const choose = (page: Element, author: string) => act(async () => {
  const choice = page.querySelector("select")!;
  choice.value = author;
  choice.dispatchEvent(new Event("change", { bubbles: true }));
});
async function fill(page: Element) {
  await type(page, "Title", "Why cork matters");
  await type(page, "What it is about, in one line", "What a cork does.");
  await type(page, "Heading", "Air");
  await type(page, "Text", "A little air gets in.\n\tNot much.");
  await type(page, "Title", "The Cork Book", 1);
  await type(page, "Who wrote or published it", "Example Press");
}
/** The form for a new lesson, open. */
async function write(start = "Write a lesson") {
  const page = await open();
  await press(page, "Your lessons");
  await press(page, start);
  return page;
}
const titles = (answer: unknown) => (answer as { value: { rows: { title: string }[] } }).value.rows.map(({ title }) => title);
const problemOf = (field: Element) => document.getElementById(field.getAttribute("aria-describedby")?.split(" ").at(-1) ?? "")?.textContent;

describe("writing a lesson", () => {
  it("says what is missing, goes to the first field that needs it, and sends nothing", async () => {
    const page = await write();
    expect(document.activeElement?.textContent).toBe("Write a lesson");
    await type(page, "Address, if it is online", "http://example.org");
    await press(page, "Publish");
    expect(document.activeElement).toBe(fields(page, "Title")[0]);
    expect(problemOf(fields(page, "Title")[0])).toBe("Give the lesson a title.");
    expect(problemOf(fields(page, "Title")[1])).toBe("Name the book, the article or the page.");
    const address = fields(page, "Address, if it is online")[0];
    expect(problemOf(address)).toBe("Use the whole address, starting with https://, or leave this empty.");
    for (const [typed, problem] of [[`https://example.org/${"x".repeat(481)}`, "Use up to 500 characters. This has 501."], ["https://example.org:8443/x", "This kind of address can’t be used here. Try another one for the same page, or leave this empty."], ["https://", "Use the whole address, starting with https://, or leave this empty."]]) {
      await type(page, "Address, if it is online", typed);
      expect(problemOf(address)).toBe(problem);
    }
    await type(page, "Title", "x".repeat(101));
    expect(problemOf(fields(page, "Title")[0])).toBe("Use up to 100 characters. This has 101.");
    expect(server.sent).toEqual([]);
  });

  it("names the problem before the field takes the focus, and says beside the button that nothing went out", async () => {
    const page = await write(), described: (string | null)[] = [], { focus } = HTMLElement.prototype;
    vi.spyOn(HTMLElement.prototype, "focus").mockImplementation(function seen(this: HTMLElement) { described.push(this.getAttribute("aria-describedby")); focus.call(this); });
    await press(page, "Publish");
    expect(described).toEqual([null, expect.stringMatching(/-problem$/)]);
    expect(fields(page, "Title")[0].getAttribute("aria-invalid")).toBe("true");
    const line = () => [...page.querySelectorAll('[role="alert"]')].map((one) => one.textContent);
    expect(line()).toEqual(["This was not sent. Check the fields marked above."]);
    await fill(page);
    expect(line()).toEqual([]);
    for (const [label, wrong] of [["Title", "Old \u202evines"], ["What it is about, in one line", ""], ["Text", "x".repeat(2001)], ["Who wrote or published it", " "]]) {
      const [field] = fields(page, label), { value } = field;
      await type(page, label, wrong);
      await press(page, "Publish");
      expect(document.activeElement).toBe(field);
      await type(page, label, value);
    }
    expect(server.sent).toEqual([]);
    await type(page, "Title", "x".repeat(100));
    await press(page, "Publish");
    expect(server.sent).toHaveLength(1);
  });

  it("asks before it takes out a part with words in it, and goes on at the title of the group", async () => {
    const page = await write();
    // The only part and the only source stay.
    expect(button(page, "Take out part 1") ?? button(page, "Take out source 1")).toBeUndefined();
    await type(page, "Heading", "First");
    await press(page, "Add a part");
    await type(page, "Heading", "Second", 1);
    await press(page, "Take out part 1");
    expect(fields(page, "Heading")).toHaveLength(2);
    await press(page, "Take it out");
    expect(fields(page, "Heading").map(({ value }) => value)).toEqual(["Second"]);
    expect(document.activeElement?.textContent).toBe("The lesson");
    for (let n = 2; n <= 8; n += 1) await press(page, "Add a part");
    for (let n = 2; n <= 12; n += 1) await press(page, "Add a source");
    expect(button(page, "Add a part") ?? button(page, "Add a source")).toBeUndefined();
    expect(page.textContent).toContain("That is as many as a lesson can have.");
  });

  it("publishes it for the one the person chose, and opens it", async () => {
    server.learn.producers.get(estate)!.team[mo] = "manager";
    const page = await write(), focused = focusedWords();
    await fill(page);
    expect([...page.querySelector("select")!.options].map(({ text }) => text)).toEqual(["Terroir", "Example Estate"]);
    await choose(page, estate);
    await press(page, "Add a part");
    expect(document.activeElement).toBe(fields(page, "Heading")[1]);
    await press(page, "Take out part 2");
    await press(page, "Publish");
    expect(server.sent[0].command).toEqual({
      kind: "publish", author: { kind: "producer", pageId: estate }, content: {
        title: "Why cork matters", summary: "What a cork does.", sections: [{ heading: "Air", text: "A little air gets in.\n Not much." }],
        sources: [{ title: "The Cork Book", by: "Example Press", url: null }], wines: [],
      },
    });
    const { value } = await server.learn.as(null).read({ view: "lessons" }) as { value: { rows: { lessonId: string }[] } };
    expect(router.push).toHaveBeenCalledWith(`/pilot/learn/lesson?id=${value.rows[0].lessonId}`);
    expect(sessionStorage.length).toBe(0);
    // Until the lesson is open there is nothing left to press a second time.
    expect(button(page, "Publish")).toBeUndefined();
    expect(focused.at(-1)).toBe("Your lesson is published.");
  });

  it("asks who a kept lesson is from when its writer has lost that page", async () => {
    server.learn.producers.get(estate)!.team[mo] = "manager";
    const page = await write();
    await fill(page);
    await choose(page, estate);
    delete server.learn.producers.get(estate)!.team[mo];
    await comeBack();
    await press(page, "Publish");
    expect(server.sent).toEqual([]);
    expect(document.activeElement).toBe(page.querySelector("select"));
    expect(problemOf(page.querySelector("select")!)).toBe("Choose who this lesson is from.");
    await choose(page, "terroir");
    await press(page, "Publish");
    expect(server.sent[0].command).toMatchObject({ author: { kind: "terroir" } });
  });

  it("stays where the person went when the answer comes after they left", async () => {
    const page = await write();
    await fill(page);
    const answer = gate();
    server.hold = answer.shut;
    await press(page, "Publish");
    expect(button(page, "Publish").getAttribute("aria-busy")).toBe("true");
    expect(fields(page, "Title")[0].disabled).toBe(true);
    await act(async () => { expect(requestWorkspaceNavigation("/pilot/home")).toBe(false); });
    expect(page.querySelector('[role="alert"]')?.textContent).toBe("This lesson is still being sent. Wait for the answer, then leave.");
    // There is no way to fold it out of sight.
    expect(button(page, "Your lessons")).toBeUndefined();
    await cleanup();
    await answer.open();
    expect(router.push).not.toHaveBeenCalled();
  });

  it("keeps the words in this tab when the form is closed or the page is left, until they are thrown away", async () => {
    server.learn.producers.get(estate)!.team[mo] = "manager";
    let page = await write();
    await choose(page, estate);
    await type(page, "Title", "Half a title");
    expect(requestWorkspaceNavigation("/pilot/home")).toBe(true);
    expect(requestWorkspaceNavigation("sign-out")).toBe(false);
    await press(page, "Close and keep my words");
    expect(document.activeElement?.textContent).toBe("What you typed is kept in this tab until you close it or sign out.");
    expect(page.textContent).toContain("You write for Terroir and Example Estate.");
    await cleanup();
    page = await write("Go on with your new lesson");
    expect(fields(page, "Title")[0].value).toBe("Half a title");
    expect(page.querySelector("select")!.value).toBe(estate);
    await press(page, "Throw away");
    expect(document.activeElement?.textContent).toBe("Keep it");
    await press(page, "Keep it");
    expect(document.activeElement?.textContent).toBe("Throw away");
    await press(page, "Throw away");
    await press(page, "Throw it away");
    expect(document.activeElement?.textContent).toBe("What you typed is thrown away.");
    expect(button(page, "Write a lesson")).toBeDefined();
    expect(sessionStorage.length).toBe(0);
  });

  it("tells a writer who left the page during the send, once they open it again, and publishes nothing twice", async () => {
    await fill(await write());
    const answer = gate();
    server.hold = answer.shut;
    await press(document.body, "Publish");
    await cleanup();
    await answer.open();
    const page = await write("Go on with your new lesson");
    expect(page.querySelector("[role=alert]")?.textContent).toBe("You sent this before, and this page didn’t get the answer. Send it again as it is: it won’t be published twice.");
    await press(page, "Publish");
    expect(server.sent[1]).toEqual(server.sent[0]);
    expect(router.push).toHaveBeenCalledTimes(1);
    expect(titles(await server.learn.as(null).read({ view: "lessons" }))).toEqual(["Why cork matters"]);
    expect(sessionStorage.length).toBe(0);
  });

  it("doesn't publish a second time after a publish that was carried out and answered with a sign-in that ended", async () => {
    const page = await write(), { fetch } = globalThis;
    await fill(page);
    vi.stubGlobal("fetch", async (address: string, init: RequestInit) => {
      const answer = await fetch(address, init);
      return init.method === "POST" ? Response.json({ message: "Sign in again." }, { status: 401 }) : answer;
    });
    await press(page, "Publish");
    expect(page.querySelector('[role="alert"]')?.textContent).toBe("Sign in again to continue.");
    vi.stubGlobal("fetch", fetch);
    await press(page, "Publish");
    expect(server.sent[1]).toEqual(server.sent[0]);
    expect(titles(await server.learn.as(null).read({ view: "lessons" }))).toEqual(["Why cork matters"]);
  });

  it("sends the same words again under the same key after an answer that never came, also after a reload", async () => {
    let page = await write();
    await fill(page);
    server.loseNext = true;
    await press(page, "Publish");
    expect(page.querySelector("[role=alert]")?.textContent).toContain("send it again as it is. If you change it first, it may be published twice.");
    expect(page.querySelectorAll("[role=alert]")).toHaveLength(1);
    // It says that it may be out, and reads again whether it is.
    await press(page, "Close and keep my words");
    expect(document.activeElement?.textContent).toBe("What you typed is kept in this tab until you close it or sign out. It may have been published all the same, so look for it on this page.");
    expect(page.querySelector("ul a")?.textContent).toBe("Why cork matters");
    await cleanup();
    page = await write("Go on with your new lesson");
    // Other words would be a lesson of their own.
    await type(page, "Title", "Why cork matters to us");
    expect(page.querySelector("[role=alert]")?.textContent).toBe("What you sent before may be published already. Close this and look for it first, or it can come out twice.");
    await type(page, "Title", "Why cork matters");
    expect(page.querySelector("[role=alert]")?.textContent).toContain("it won’t be published twice.");
    await press(page, "Publish");
    expect(server.sent).toHaveLength(2);
    expect(server.sent[1]).toEqual(server.sent[0]);
    expect(titles(await server.learn.as(null).read({ view: "lessons" }))).toEqual(["Why cork matters"]);
  });

  /** A lesson that was published, and the answer lost. */
  async function loseOne() {
    const page = await write();
    await fill(page);
    server.loseNext = true;
    await press(page, "Publish");
    return page;
  }
  const alerts = (page: Element) => [...page.querySelectorAll('[role="alert"]')].map((one) => one.textContent);
  const TWICE = "What you sent before may be published already. Close this and look for it first, or it can come out twice.";

  it.each([["removed", (id: string) => run(server.learn, mo, { kind: "remove", lessonId: id })], ["hidden", async (id: string) => server.learn.hidden.add(id)]])("keeps the words when the lesson from before was %s in the meantime, and doesn't call it published", async (_, take) => {
    const page = await loseOne();
    const { rows: [{ lessonId }] } = (await server.learn.as(null).read({ view: "lessons" }) as { value: { rows: { lessonId: string }[] } }).value;
    await take(lessonId);
    await press(page, "Publish");
    expect(alerts(page)).toEqual(["This was published before, and it was removed or hidden since. Nothing new was published. What you typed is still here. If the first one is shown again later, publishing this now makes two."]);
    expect(document.activeElement?.textContent).toBe(alerts(page)[0]);
    expect(router.push).not.toHaveBeenCalled();
    expect(fields(page, "Title")[0].value).toBe("Why cork matters");
    expect(sessionStorage.length).toBe(1);
    // The next press is a new lesson.
    await press(page, "Publish");
    expect(titles(await server.learn.as(null).read({ view: "lessons" }))).toEqual(["Why cork matters"]);
    expect(router.push).toHaveBeenCalledTimes(1);
    expect(sessionStorage.length).toBe(0);
  });

  it.each(["lost" as const, 401])("takes an answer to what was sent before as it is when it can't be read again: %s", async (answer) => {
    const page = await loseOne();
    server.nextRead = [answer === "lost" ? answer : Response.json({ code: "SETUP_AUTH_REQUIRED" }, { status: answer })];
    await press(page, "Publish");
    expect(router.push).toHaveBeenCalledTimes(1);
  });

  it("still says that the words are kept, and what isn't known, while nothing can be read", async () => {
    const page = await loseOne();
    server.lost = ["lessons", "authoring"];
    await comeBack();
    expect(readable(page)).toContain("You see it again as soon as this page loads.We don’t know yet if your lesson was published.");
    server.lost = [];
    await comeBack();
    server.lost = ["lessons", "authoring"];
    await press(page, "Close and keep my words");
    expect(readable(page)).toContain("What you typed is kept in this tab.We don’t know yet if your lesson was published.");
    expect(readable(page)).not.toContain("Your lessons");
    server.lost = [];
    await press(page, "Try again");
    expect(readable(page)).toContain("It may have been published all the same, so look for it on this page.");
    expect(readable(page)).not.toContain("know yet");
    await press(page, "Go on with your new lesson");
    await press(page, "Publish");
    server.lost = ["lessons", "authoring"];
    await comeBack();
    expect(readable(page)).not.toMatch(/What you typed|know yet/);
  });

  it("still sends the first words under their own key after others were refused", async () => {
    const page = await loseOne();
    await type(page, "Title", "Another title");
    server.learn.members.get(mo)!.suspended = true;
    await press(page, "Publish");
    expect(alerts(page)).toEqual([expect.stringContaining("Your account is suspended"), TWICE]);
    server.learn.members.get(mo)!.suspended = false;
    await type(page, "Title", "Why cork matters");
    await press(page, "Publish");
    expect(server.sent).toHaveLength(3);
    expect(server.sent[2]).toEqual(server.sent[0]);
    expect(titles(await server.learn.as(null).read({ view: "lessons" }))).toEqual(["Why cork matters"]);
  });

  it.each([
    ["that is too busy", () => new Response(null, { status: 429 })],
    ["that is not ready", () => Response.json({ code: "not_ready", message: "x" }, { status: 503 })],
    ["that has turned the account off", () => Response.json({ code: "SETUP_ACTOR_DISABLED", message: "x" }, { status: 403 })],
  ])("keeps the key of a send without an answer after an answer from a server %s", async (_, answer) => {
    const page = await loseOne();
    server.turnAway = answer();
    await press(page, "Publish");
    expect(page.textContent).not.toContain("nothing was saved");
    await press(page, "Publish");
    expect(new Set(server.sent.map(({ operationKey }) => operationKey)).size).toBe(1);
    expect(titles(await server.learn.as(null).read({ view: "lessons" }))).toEqual(["Why cork matters"]);
  });

  it("gives a refused lesson a new key, because nothing was sent before that may be out", async () => {
    const page = await write();
    await fill(page);
    server.turnAway = Response.json({ code: "SAFETY_SLOW_DOWN", message: "x" }, { status: 429 });
    await press(page, "Publish");
    expect(alerts(page)).toHaveLength(1);
    await press(page, "Publish");
    expect(server.sent[1].operationKey).not.toBe(server.sent[0].operationKey);
  });

  it("warns before other words go out after a sign-in that ended, and holds a sign-out again", async () => {
    const page = await write();
    await fill(page);
    const { fetch } = globalThis;
    vi.stubGlobal("fetch", async (address: string, init: RequestInit = {}) => {
      const answer = await fetch(address, init);
      return init.method === "POST" ? Response.json({ message: "Sign in again." }, { status: 401 }) : answer;
    });
    await press(page, "Publish");
    expect(requestWorkspaceNavigation("sign-out")).toBe(true);
    await type(page, "Title", "Another title");
    expect(alerts(page)).toEqual([TWICE]);
    expect(requestWorkspaceNavigation("sign-out")).toBe(false);
  });

  it("says that it may be out also to a writer who can't send it again", async () => {
    const page = await loseOne();
    server.learn.members.get(mo)!.moderator = false;
    await comeBack();
    expect(alerts(page)).toEqual(["You can’t write lessons any more. Copy what you want to keep.", "What you sent before may be published already."]);
  });

  it("says about a press with a field missing only that this was not sent", async () => {
    const page = await loseOne();
    await type(page, "Title", "");
    await press(page, "Publish");
    expect(alerts(page)).toEqual([TWICE, "This was not sent. Check the fields marked above."]);
  });

  it("brings what came of it into view", async () => {
    const page = await write(), seen: (string | null)[] = [];
    await type(page, "Title", "Mine");
    HTMLElement.prototype.scrollIntoView = function scrolled(this: HTMLElement) { seen.push(this.textContent); };
    await press(page, "Close and keep my words");
    delete (HTMLElement.prototype as Partial<HTMLElement>).scrollIntoView;
    expect(seen).toEqual(["What you typed is kept in this tab until you close it or sign out."]);
  });

  it("says when the device can't keep the words, doesn't offer to, and still sends the same again under the same key", async () => {
    vi.stubGlobal("sessionStorage", { length: 0, key: () => null, getItem: () => null, setItem: () => { throw new Error("Full."); }, removeItem: () => undefined, clear: () => undefined });
    const page = await write();
    await fill(page);
    expect(page.querySelector('[role="alert"]')?.textContent).toContain("This device can’t keep what you typed.");
    expect(button(page, "Close and keep my words")).toBeUndefined();
    expect(button(page, "Throw away")).toBeDefined();
    server.loseNext = true;
    await press(page, "Publish");
    await press(page, "Publish");
    expect(server.sent).toHaveLength(2);
    expect(server.sent[1]).toEqual(server.sent[0]);
  });
});

describe("a form that is open when the writer comes back to the tab", () => {
  it("gets the focus back in the same field, and says why, without a hole in the page, when the check gets no answer", async () => {
    const page = await write();
    await type(page, "Address, if it is online", "https://");
    const field = fields(page, "Address, if it is online")[0];
    field.focus();
    await comeBack();
    expect(document.activeElement).toBe(field);
    server.lost = ["authoring"];
    await comeBack();
    expect(page.querySelector("form")!.closest(".invisible[inert][hidden]")).not.toBeNull();
    expect(page.textContent).toContain("The lesson you are writing is still here.");
    server.lost = ["authoring", "lessons"];
    await comeBack();
    expect(page.querySelectorAll('[role="alert"]')).toHaveLength(1);
    expect(document.activeElement).not.toBe(field);
    expect(page.querySelector('[role="alert"]')?.textContent).toContain("couldn’t load");
    server.lost = [];
    await press(page, "Try again");
    expect(field.closest("[inert]")).toBeNull();
    expect(document.activeElement).toBe(field);
    expect(field.value).toBe("https://");
  });

  it("brings that field back into view only when the page was short meanwhile", async () => {
    const page = await write(), focus = vi.spyOn(HTMLElement.prototype, "focus");
    fields(page, "Title")[1].focus();
    await comeBack();
    expect(focus).toHaveBeenLastCalledWith({ preventScroll: true });
    server.lost = ["authoring", "lessons"];
    await comeBack();
    server.lost = [];
    await comeBack();
    expect(focus.mock.contexts.at(-1)).toBe(fields(page, "Title")[1]);
    expect(focus).toHaveBeenLastCalledWith({ preventScroll: false });
    await comeBack();
    expect(focus).toHaveBeenLastCalledWith({ preventScroll: true });
    // They had scrolled away from it to read something else.
    for (const [top, bottom] of [[-900, -856], [2000, 2044]]) {
      vi.spyOn(fields(page, "Title")[1], "getBoundingClientRect").mockReturnValue({ top, bottom } as DOMRect);
      server.lost = ["authoring", "lessons"];
      await comeBack();
      server.lost = [];
      await comeBack();
      expect(document.activeElement).toBe(fields(page, "Title")[1]);
      expect(focus).toHaveBeenLastCalledWith({ preventScroll: true });
    }
  });

  it("stays with its words when the writer may not write any more", async () => {
    server.learn.members.get(mo)!.moderator = false;
    server.learn.producers.get(estate)!.team[mo] = "manager";
    const page = await write();
    await type(page, "Title", "Mine");
    delete server.learn.producers.get(estate)!.team[mo];
    await comeBack();
    expect(fields(page, "Title")[0].value).toBe("Mine");
    expect(page.querySelector('[role="alert"]')?.textContent).toBe("You can’t write lessons any more. Copy what you want to keep.");
    expect(button(page, "Publish")).toBeUndefined();
  });

  it("makes way for the age page once its writer is signed out, also when the device can't keep the words", async () => {
    vi.stubGlobal("sessionStorage", { length: 0, key: () => null, getItem: () => null, setItem: () => { throw new Error("Full."); }, removeItem: () => undefined, clear: () => undefined });
    const page = await write();
    await type(page, "Title", "Mine");
    server.signedIn = null;
    server.nextRead = [1, 2].map(() => Response.json({ code: "age_needed", message: "Confirm." }, { status: 403 }));
    await comeBack();
    expect(router.replace).toHaveBeenCalledWith(expect.stringContaining("/pilot/age?next="));
    await comeBack();
    expect(page.textContent).toContain("This device couldn’t keep the lesson you were writing, so it is gone.");
  });

  it("stays when one check says that the sign-in ended", async () => {
    const page = await write();
    await type(page, "Title", "Mine");
    server.nextRead = [Response.json({ message: "Sign in again." }, { status: 401 })];
    const [title] = fields(page, "Title");
    await comeBack();
    expect(fields(page, "Title")[0]).toBe(title);
    expect(title.closest("[inert]")).toBeNull();
  });

  it("doesn't call it a lost right while the part isn't ready", async () => {
    const page = await write();
    await type(page, "Title", "Mine");
    vi.stubGlobal("fetch", async () => Response.json({ code: "not_ready", message: "x" }, { status: 503 }));
    await comeBack();
    expect(page.querySelector("form")?.textContent).toContain("You can’t publish this right now.");
    expect(page.textContent).not.toContain("any more");
  });

  it("stays with its words, and the reason, when the account was turned off", async () => {
    const page = await write();
    await type(page, "Title", "Mine");
    server.learn.members.get(mo)!.turnedOff = true;
    await comeBack();
    expect(fields(page, "Title")[0].closest("[inert], [hidden]")).toBeNull();
    expect(fields(page, "Title")[0].value).toBe("Mine");
    expect(page.querySelector('[role="alert"]')?.textContent).toBe("From the server.");
    expect(page.textContent).not.toContain("is still here");
    expect(button(page, "Publish")).toBeUndefined();
  });

  it("stays open when the age answer ran out, and leaves the red button to the way to give it", async () => {
    const page = await write();
    await type(page, "Title", "Mine");
    const [title] = fields(page, "Title");
    title.focus();
    server.learn.members.get(mo)!.ageConfirmed = false;
    await comeBack();
    expect(fields(page, "Title")[0]).toBe(title);
    expect(document.activeElement).toBe(title);
    expect([...page.querySelectorAll(".bg-primary")].map((one) => one.textContent)).toEqual(["Confirm your age"]);
    await press(page, "Close and keep my words");
    expect([...page.querySelectorAll(".bg-primary")].map((one) => one.textContent)).toEqual(["Confirm your age"]);
  });

  it("lets a writer who closed it before they lost the right see their words again", async () => {
    server.learn.members.get(mo)!.moderator = false;
    server.learn.producers.get(estate)!.team[mo] = "manager";
    let page = await write();
    await type(page, "Title", "Three hours of typing");
    await press(page, "Close and keep my words");
    for (const lose of [() => { delete server.learn.producers.get(estate)!.team[mo]; }, () => { server.learn.members.get(mo)!.turnedOff = true; }]) {
      lose();
      await cleanup();
      page = await open();
      await press(page, "Your lessons");
      await press(page, "See the lesson you were writing");
      expect(fields(page, "Title")[0].value).toBe("Three hours of typing");
      expect(button(page, "Publish")).toBeUndefined();
      await press(page, "Close and keep my words");
    }
    await press(page, "See the lesson you were writing");
    await press(page, "Throw away");
    await press(page, "Throw it away");
    expect(document.activeElement?.textContent).toBe("What you typed is thrown away.");
    expect(sessionStorage.length).toBe(0);
  });

  it.each([["whose account was turned off", () => { server.learn.members.get(mo)!.turnedOff = true; }], ["without a profile", () => { server.learn.members.delete(mo); }]])("keeps the way to their words in its place for a writer %s", async (_, lose) => {
    const page = await write();
    await type(page, "Title", "Mine");
    await press(page, "Close and keep my words");
    lose();
    await comeBack();
    const see = button(page, "See the lesson you were writing"), answers = [gate(), gate()];
    see.focus();
    const { fetch } = globalThis;
    vi.stubGlobal("fetch", async (address: string, init?: RequestInit) => { await answers[address.includes("authoring") ? 1 : 0].shut; return fetch(address, init); });
    await comeBack();
    expect(see.closest("[inert]")).not.toBeNull();
    expect(see.closest("[hidden]")).toBeNull();
    for (const { open: arrive } of answers) await arrive();
    expect(see.isConnected && see.closest("[inert]") === null).toBe(true);
    expect(document.activeElement).toBe(see);
  });

  it("shows one red button to a writer without a profile who opens both of their lists", async () => {
    const page = await write();
    await type(page, "Title", "Mine");
    server.learn.members.delete(mo);
    await comeBack();
    await press(page, "Lessons you finished");
    expect(page.querySelectorAll("a[href='/pilot/people/join']")).toHaveLength(2);
    expect(page.querySelectorAll(".bg-primary")).toHaveLength(1);
  });

  it("doesn't look like someone who may not write while that is still asked", async () => {
    const page = await write();
    await type(page, "Title", "Mine");
    await cleanup();
    const answer = gate(), { fetch } = globalThis;
    vi.stubGlobal("fetch", async (address: string, init?: RequestInit) => { if (address.includes("authoring")) await answer.shut; return fetch(address, init); });
    const again = await open();
    expect(again.textContent).not.toContain("Your lessons");
    await answer.open();
    expect(button(again, "Go on with your new lesson")).toBeDefined();
  });

  it("says that the way back to kept words could not be read, and tries again", async () => {
    const page = await write();
    await type(page, "Title", "Mine");
    await cleanup();
    server.lost = ["authoring"];
    const again = await open();
    server.lost = [];
    await press(again, "Try again");
    await press(again, "Your lessons");
    expect(button(again, "Go on with your new lesson")).toBeDefined();
  });

  it("tells a writer whose sign-in ended when this device could not keep the words", async () => {
    vi.stubGlobal("sessionStorage", { length: 0, key: () => null, getItem: () => null, setItem: () => { throw new Error("Full."); }, removeItem: () => undefined, clear: () => undefined });
    const page = await write();
    await type(page, "Title", "Mine");
    server.signedIn = null;
    await comeBack();
    expect(page.querySelector('[role="alert"]')?.textContent).toBe("You’re signed out. This device couldn’t keep the lesson you were writing, so it is gone.Sign in");
  });

  it("tells a writer whose sign-in ended that the words are still there", async () => {
    const page = await write();
    await type(page, "Title", "Mine");
    server.signedIn = null;
    await comeBack();
    expect(fields(page, "Title")).toEqual([]);
    expect(page.querySelector('[role="alert"]')?.textContent).toContain("The lesson you were writing is still in this tab.");
    expect(links(page).some((href) => href?.startsWith("/login?next="))).toBe(true);
    // Also when the list itself is refused.
    server.nextRead = [401, 401].map((status) => Response.json({ message: "Sign in again." }, { status }));
    await comeBack();
    expect(page.textContent).toContain("The lesson you were writing is still in this tab.");
  });

  it("gives an answer that came for the person before to nobody", async () => {
    const page = await write(), answer = gate();
    await fill(page);
    server.hold = answer.shut;
    await press(page, "Publish");
    server.signedIn = ana;
    await comeBack();
    await answer.open();
    expect(router.push).not.toHaveBeenCalled();
    expect(page.textContent).not.toContain("published");
    expect(sessionStorage.length).toBe(0);
  });
});
