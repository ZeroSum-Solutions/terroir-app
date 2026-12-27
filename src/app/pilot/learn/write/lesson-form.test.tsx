import { act, useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { LearnRead, LessonAuthor } from "@/domains/pilot/learn/port";
import { ACCOUNT_CHANGED } from "@/lib/pilot/account-contract";
import { requestWorkspaceNavigation } from "@/lib/pilot/navigation-events";
import { cleanup, mount } from "@/test/render";

import { button, estate, fields, links, mo, press, pretendLearn, run, settle, type } from "../learn.test-helper";
import { LessonForm } from "./lesson-form";

const AUTHORS: LessonAuthor[] = [{ kind: "terroir" }, { kind: "producer", pageId: estate, name: "Example Estate" }];
let server: ReturnType<typeof pretendLearn>;
beforeEach(() => { server = pretendLearn(mo); });
afterEach(async () => {
  await cleanup();
  sessionStorage.clear();
  window.dispatchEvent(new Event("terroir:session-changed"));
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

/** The form by itself, for Mo, until it says what came of it. */
function Page() {
  const [came, setCame] = useState("");
  return came ? <p>{came}</p> : <LessonForm accountId={mo} authors={AUTHORS} right="yes" shown failed={false} onPublished={({ kind, outcome }) => setCame(`${kind}: ${outcome}`)} onClose={setCame} />;
}
async function open() {
  const page = await mount(<Page />);
  await settle();
  return page;
}
async function fill(page: Element) {
  await type(page, "Title", "Why cork matters");
  await type(page, "What it is about, in one line", "What a cork does.");
  await type(page, "Heading", "Air");
  await type(page, "Text", "A little air gets in.\n\tNot much.");
  await type(page, "Title", "The Cork Book", 1);
  await type(page, "Who wrote or published it", "Example Press");
}
const published = async () => (await server.learn.as(null).read({ view: "lessons" }) as { value: LearnRead<"lessons"> }).value.rows.map(({ title }) => title);
const problemOf = (field: Element) => document.getElementById(field.getAttribute("aria-describedby")?.split(" ").at(-1) ?? "")?.textContent;
const alerts = (page: Element) => [...page.querySelectorAll('[role="alert"]')].map((one) => one.textContent);
/** Every command is carried out, and answered as by a sign-in that ended. */
function endSignIn() {
  const { fetch } = globalThis;
  vi.stubGlobal("fetch", async (address: string, init: RequestInit = {}) => {
    const answer = await fetch(address, init);
    return init.method === "POST" ? Response.json({ message: "Sign in again." }, { status: 401 }) : answer;
  });
  return () => vi.stubGlobal("fetch", fetch);
}

describe("a new lesson", () => {
  it("says what is missing, goes to the first field that needs it, and sends nothing", async () => {
    const page = await open();
    expect(document.activeElement?.textContent).toBe("Write a lesson");
    expect(page.querySelector("[aria-invalid], [role=alert]")).toBeNull();
    await press(page, "Publish");
    expect(document.activeElement).toBe(fields(page, "Title")[0]);
    expect(problemOf(fields(page, "Title")[0])).toBe("Give the lesson a title.");
    expect(problemOf(fields(page, "Title")[1])).toBe("Name the book, the article or the page.");
    await type(page, "Address, if it is online", "http://example.org");
    expect(problemOf(fields(page, "Address, if it is online")[0])).toBe("Use the whole address, starting with https://, or leave this empty.");
    expect(server.sent).toEqual([]);
  });

  it("names the problem before the field takes the focus, and says beside the button that nothing went out", async () => {
    const page = await open(), described: (string | null)[] = [], { focus } = HTMLElement.prototype;
    vi.spyOn(HTMLElement.prototype, "focus").mockImplementation(function seen(this: HTMLElement) { described.push(this.getAttribute("aria-describedby")); focus.call(this); });
    await press(page, "Publish");
    expect(described).toEqual([null, expect.stringMatching(/-problem$/)]);
    expect(fields(page, "Title")[0].getAttribute("aria-invalid")).toBe("true");
    expect(alerts(page)).toEqual(["This was not sent. Check the fields marked above."]);
    await fill(page);
    expect(alerts(page)).toEqual([]);
    for (const [label, wrong] of [["Title", "Old \u202evines"], ["What it is about, in one line", ""], ["Text", "x".repeat(2001)], ["Who wrote or published it", " "]]) {
      const [field] = fields(page, label), { value } = field;
      await type(page, label, wrong);
      await press(page, "Publish");
      expect(document.activeElement).toBe(field);
      await type(page, label, value);
    }
    expect(server.sent).toEqual([]);
    await press(page, "Publish");
    expect(server.sent).toHaveLength(1);
  });

  it("goes out with every part and source, for the one the person chose", async () => {
    const page = await open(), choice = page.querySelector("select")!;
    await fill(page);
    expect([...choice.options].map(({ text }) => text)).toEqual(["Terroir", "Example Estate"]);
    await act(async () => { choice.value = estate; choice.dispatchEvent(new Event("change", { bubbles: true })); });
    await press(page, "Add a part");
    expect(document.activeElement).toBe(fields(page, "Heading")[1]);
    await type(page, "Heading", "Light", 1);
    await type(page, "Text", "Keep it dark.", 1);
    await press(page, "Add a source");
    await press(page, "Take out source 2");
    server.learn.producers.get(estate)!.team[mo] = "manager";
    await press(page, "Publish");
    expect(server.sent[0].command).toEqual({
      kind: "publish", author: { kind: "producer", pageId: estate }, content: {
        title: "Why cork matters", summary: "What a cork does.", sections: [{ heading: "Air", text: "A little air gets in.\n Not much." }, { heading: "Light", text: "Keep it dark." }],
        sources: [{ title: "The Cork Book", by: "Example Press", url: null }], wines: [],
      },
    });
    expect(page.textContent).toBe("publish: done");
    expect(sessionStorage.length).toBe(0);
  });

  it("asks before it takes out words, takes out only those, and has room for as many as a lesson can have", async () => {
    const page = await open(), values = (label: string) => fields(page, label).map(({ value }) => value);
    expect([button(page, "Take out part 1"), button(page, "Take out source 1")]).toEqual([undefined, undefined]);
    for (const [kind, label, most] of [["part", "Text", 8], ["source", "Who wrote or published it", 12]] as const) {
      for (let n = 1; n < most; n += 1) { expect(button(page, `Add a ${kind}`)).toBeDefined(); await press(page, `Add a ${kind}`); }
      expect(button(page, `Add a ${kind}`)).toBeUndefined();
      for (let n = 0; n < 3; n += 1) await type(page, label, `Words ${n + 1}`, n);
      await press(page, `Take out ${kind} 2`);
      expect(values(label).slice(0, 3)).toEqual(["Words 1", "Words 2", "Words 3"]);
      await press(page, "Take it out");
      expect(values(label).slice(0, 3)).toEqual(["Words 1", "Words 3", ""]);
      expect(values(label)).toHaveLength(most - 1);
    }
  });

  it("marks the fields that are missing also after an earlier part was taken out", async () => {
    const page = await open();
    await press(page, "Add a part");
    await press(page, "Take out part 1");
    // Nothing is typed yet.
    expect([button(page, "Close") === undefined, sessionStorage.length]).toEqual([false, 0]);
    expect(requestWorkspaceNavigation("sign-out")).toBe(true);
    await fill(page);
    await type(page, "Heading", "");
    await press(page, "Publish");
    expect(document.activeElement).toBe(fields(page, "Heading")[0]);
    expect(problemOf(fields(page, "Heading")[0])).toBe("Give this part a heading.");
  });

  it("shows a writer without the member terms where they are", async () => {
    const page = await open();
    await fill(page);
    server.learn.members.get(mo)!.consented = false;
    await press(page, "Publish");
    expect(alerts(page)).toEqual(["Agree to the member terms first. Nothing was saved."]);
    expect([...page.querySelectorAll("a")].map((link) => [link.textContent, link.getAttribute("href")])).toEqual([["See the member terms", "/pilot/people/me"]]);
  });

  it("isn't published a second time after a publish that was carried out and answered with a sign-in that ended", async () => {
    const page = await open(), signInAgain = endSignIn();
    await fill(page);
    await press(page, "Publish");
    expect(alerts(page)[0]).toBe("Sign in again to continue.");
    expect(links(page)[0]).toMatch(/^\/login\?next=/);
    signInAgain();
    await press(page, "Publish");
    expect(server.sent[1]).toEqual(server.sent[0]);
    expect(await published()).toEqual(["Why cork matters"]);
  });

  it("warns before other words go out after a sign-in that ended, and still holds a sign-out, which would take the words with it", async () => {
    const page = await open();
    await fill(page);
    endSignIn();
    await press(page, "Publish");
    // Following "Sign in" asks nothing, because the words are kept.
    const leaving = new Event("beforeunload", { cancelable: true });
    window.dispatchEvent(leaving);
    expect(leaving.defaultPrevented).toBe(false);
    expect(requestWorkspaceNavigation("sign-out")).toBe(false);
    await type(page, "Title", "Another title");
    expect(alerts(page)).toEqual([TWICE]);
    expect(requestWorkspaceNavigation("sign-out")).toBe(false);
  });
});

const TWICE = "What you sent before may be published already. Close this and look for it first, or it can come out twice.";
const AGAIN = "You sent this before, and this page didn’t get the answer. Send it again as it is: it won’t be published twice.";

describe("a new lesson whose answer was lost", () => {
  async function loseOne() {
    const page = await open();
    await fill(page);
    server.loseNext = true;
    await press(page, "Publish");
    return page;
  }

  it("goes out under the same key again, and other words are named as a lesson of their own", async () => {
    const page = await loseOne();
    expect(alerts(page)).toEqual([expect.stringContaining("send it again as it is. If you change it first, it may be published twice.")]);
    await type(page, "Title", "Why cork matters to us");
    expect(alerts(page)).toEqual([TWICE]);
    await type(page, "Title", "Why cork matters");
    expect(alerts(page)).toEqual([AGAIN]);
    await press(page, "Publish");
    expect(server.sent).toHaveLength(2);
    expect(server.sent[1]).toEqual(server.sent[0]);
    expect(await published()).toEqual(["Why cork matters"]);
  });

  it.each([["removed", (id: string) => run(server.learn, mo, { kind: "remove", lessonId: id })], ["hidden", async (id: string) => server.learn.hidden.add(id)]])("keeps its words when it was %s in the meantime, and isn't called published", async (_, take) => {
    const page = await loseOne();
    const { value: { rows: [{ lessonId }] } } = await server.learn.as(null).read({ view: "lessons" }) as { value: LearnRead<"lessons"> };
    await take(lessonId);
    await press(page, "Publish");
    expect(alerts(page)).toEqual(["This was published before, and it was removed or hidden since. Nothing new was published. What you typed is still here. If the first one is shown again later, publishing this now makes two."]);
    expect(document.activeElement?.textContent).toBe(alerts(page)[0]);
    expect(fields(page, "Title")[0].value).toBe("Why cork matters");
    expect(sessionStorage.length).toBe(1);
    // The next press is a new lesson.
    await press(page, "Publish");
    expect(await published()).toEqual(["Why cork matters"]);
    expect(page.textContent).toBe("publish: done");
    expect(sessionStorage.length).toBe(0);
  });

  it.each(["lost" as const, 401])("is taken as published when it can't be read again: %s", async (answer) => {
    const page = await loseOne();
    server.nextRead = [answer === "lost" ? answer : Response.json({ code: "SETUP_AUTH_REQUIRED" }, { status: answer })];
    await press(page, "Publish");
    expect(page.textContent).toBe("publish: done");
  });

  it("still goes out under its own key after other words were refused", async () => {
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
    expect(await published()).toEqual(["Why cork matters"]);
  });

  it.each([
    ["that is too busy", () => new Response(null, { status: 429 })],
    ["that is not ready", () => Response.json({ code: "not_ready", message: "x" }, { status: 503 })],
    ["whose sign-in has ended", () => Response.json({ message: "Sign in again." }, { status: 401 })],
    ["that says no without a reason", () => new Response(null, { status: 403 })],
    ...["SETUP_ACTOR_DISABLED", "age_needed", ACCOUNT_CHANGED, "PEOPLE_NOT_JOINED", "LEARN_REQUEST_INVALID"].map((code): [string, () => Response] => [`that says ${code}`, () => Response.json({ code, message: "x" }, { status: 403 })]),
  ])("keeps its key after an answer from a server %s", async (_, answer) => {
    const page = await loseOne();
    server.turnAway = answer();
    await press(page, "Publish");
    await press(page, "Publish");
    expect(new Set(server.sent.map(({ operationKey }) => operationKey)).size).toBe(1);
    expect(await published()).toEqual(["Why cork matters"]);
  });

  it("is something else than one that was refused, which gets a new key", async () => {
    const page = await open();
    await fill(page);
    server.turnAway = Response.json({ code: "SAFETY_SLOW_DOWN", message: "x" }, { status: 429 });
    await press(page, "Publish");
    expect(alerts(page)).toHaveLength(1);
    await press(page, "Publish");
    expect(server.sent[1].operationKey).not.toBe(server.sent[0].operationKey);
  });

  it("is told from a press with a field missing, which was not sent", async () => {
    const page = await loseOne();
    await type(page, "Title", "");
    await press(page, "Publish");
    expect(alerts(page)).toEqual([TWICE, "This was not sent. Check the fields marked above."]);
  });

  it("is named once more when the form is closed", async () => {
    const page = await loseOne();
    await press(page, "Throw away");
    await press(page, "Throw it away");
    expect(page.textContent).toBe("What you typed is thrown away. It may have been published all the same, so look for it on this page.");
  });
});
