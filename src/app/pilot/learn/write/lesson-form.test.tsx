import { act } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { requestWorkspaceNavigation } from "@/lib/pilot/navigation-events";
import { cleanup, mount } from "@/test/render";

import { ana, button, comeBack, estate, fields, focusedWords, gate, mo, press, pretendLearn, settle, type } from "../learn.test-helper";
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

  it("holds every way out until the words are published or thrown away", async () => {
    server.learn.producers.get(estate)!.team[mo] = "manager";
    const page = await write();
    await type(page, "Title", "Half a title");
    await act(async () => { expect(requestWorkspaceNavigation("/pilot/home")).toBe(false); });
    expect(page.querySelector("[role=alert]")?.textContent).toBe("What you typed is not published. Publish it, copy it or throw it away, then leave.");
    await press(page, "Throw away");
    expect(document.activeElement?.textContent).toBe("Keep it");
    await press(page, "Keep it");
    expect(document.activeElement?.textContent).toBe("Throw away");
    await press(page, "Throw away");
    await press(page, "Throw it away");
    expect(document.activeElement?.textContent).toBe("What you typed is thrown away.");
    expect(page.textContent).toContain("You write for Terroir and Example Estate.");
    expect(requestWorkspaceNavigation("/pilot/home")).toBe(true);
    await press(page, "Write a lesson");
    expect(fields(page, "Title")[0].value).toBe("");
    await press(page, "Close");
    expect(document.activeElement?.textContent).toBe("The form is closed.");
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

  it("sends the same words again under the same key after an answer that never came", async () => {
    const page = await write();
    await fill(page);
    server.loseNext = true;
    await press(page, "Publish");
    expect(page.querySelector("[role=alert]")?.textContent).toContain("send it again as it is. If you change it first, it may be published twice.");
    await press(page, "Publish");
    expect(server.sent[1]).toEqual(server.sent[0]);
    expect(titles(await server.learn.as(null).read({ view: "lessons" }))).toEqual(["Why cork matters"]);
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

  it("shows one red button to a writer without a profile who opens both of their lists", async () => {
    const page = await write();
    await type(page, "Title", "Mine");
    server.learn.members.delete(mo);
    await comeBack();
    await press(page, "Lessons you finished");
    expect(page.querySelectorAll("a[href='/pilot/people/join']")).toHaveLength(2);
    expect(page.querySelectorAll(".bg-primary")).toHaveLength(1);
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
