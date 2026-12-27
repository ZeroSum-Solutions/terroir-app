import { act } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { cleanup, mount } from "@/test/render";

import { ana, button, comeBack, content, gate, links, mo, press, pretendLearn, publish, run, scrolledWords, settle, uuid } from "../learn.test-helper";
import { dayOf } from "../learn-words";
import { LessonReader } from "./lesson-reader";

const router = vi.hoisted(() => ({ replace: () => undefined }));
vi.mock("next/navigation", () => ({ useRouter: () => router }));

let server: ReturnType<typeof pretendLearn>, id: string;
beforeEach(async () => { server = pretendLearn(ana); id = await publish(server.learn); });
afterEach(async () => {
  await cleanup();
  window.dispatchEvent(new Event("terroir:session-changed"));
  vi.unstubAllGlobals();
});

async function open() {
  const page = await mount(<LessonReader id={id} />);
  await settle();
  return page;
}
const kept = async () => {
  const answer = await server.learn.as(ana).read({ view: "lesson", id });
  return answer.ok ? answer.value.mine?.finished?.version ?? null : answer.refusal;
};
const status = (page: Element) => page.querySelector('[aria-label="Your progress"] [role="status"]')?.textContent;
const revise = (expectedVersion: number, note: string) =>
  run(server.learn, mo, { kind: "revise", lessonId: id, expectedVersion, note, content: content({ summary: note }) });

describe("marking a lesson as done", () => {
  it("saves it, says so where the button was, and still knows it when the page is opened again", async () => {
    const page = await open();
    await press(page, "Mark as done");
    expect(await kept()).toBe(1);
    expect(document.activeElement?.textContent).toBe("Done. It’s in your finished lessons.");
    expect(button(page, "Mark as done")).toBeUndefined();
    await cleanup();
    const again = await open();
    expect(again.textContent).toContain("You finished this lesson on");
    await press(again, "Not done yet");
    expect(await kept()).toBeNull();
    expect(document.activeElement?.textContent).toBe("This lesson isn’t marked as done any more.");
    expect(button(again, "Mark as done")).toBeDefined();
  });

  it("sends one command for two quick presses, and each later one under a key of its own", async () => {
    const page = await open();
    const done = button(page, "Mark as done");
    await act(async () => { done.click(); done.click(); });
    await settle();
    await press(page, "Not done yet");
    await press(page, "Mark as done");
    expect(server.sent.map(({ command }) => command.kind)).toEqual(["finish", "unfinish", "finish"]);
    expect(new Set(server.sent.map(({ operationKey }) => operationKey)).size).toBe(3);
  });

  it("takes a tap, and the second half of a double tap for what it is", async () => {
    const page = await open(), tap = async (words: string) => { await act(async () => { button(page, words).dispatchEvent(new MouseEvent("click", { bubbles: true, detail: 1 })); }); await settle(); };
    await tap("Mark as done");
    expect(await kept()).toBe(1);
    await tap("Not done yet");
    expect(await kept()).toBe(1);
  });

  it("leaves the focus where the reader went meanwhile, and says no longer that it is done when it isn't", async () => {
    const page = await open(), answer = gate(), link = page.querySelector("a")!;
    server.hold = answer.shut;
    await press(page, "Mark as done");
    link.focus();
    await answer.open();
    expect(document.activeElement).toBe(link);
    expect(status(page)).toBe("Done. It’s in your finished lessons.");
    await run(server.learn, ana, { kind: "unfinish", lessonId: id });
    await comeBack();
    expect(status(page)).toBe("");
  });

  it("takes an answer about something else for no answer", async () => {
    const page = await open(), { fetch } = globalThis;
    let signal: unknown;
    vi.stubGlobal("fetch", async (address: string, init: RequestInit) => {
      ({ signal } = init);
      return Response.json({ ...await (await fetch(address, init)).json(), lessonId: uuid(999) });
    });
    await press(page, "Mark as done");
    expect(page.querySelector('[role="alert"]')?.textContent).toContain("we don’t know if this was saved");
    // It stops by itself when nothing comes.
    expect(signal).toBeInstanceOf(AbortSignal);
  });

  it("leaves the button and says why when the answer is lost or refused", async () => {
    const page = await open(), scrolled = scrolledWords();
    const { fetch } = globalThis;
    vi.stubGlobal("fetch", async () => new Response("", { status: 500 }));
    await press(page, "Mark as done");
    expect(scrolled).toEqual([expect.stringContaining("we don’t know if this was saved")]);
    expect(page.querySelector('[role="alert"]')?.textContent).toBe(scrolled[0]);
    vi.stubGlobal("fetch", fetch);
    server.learn.members.get(ana)!.ageConfirmed = false;
    await press(page, "Mark as done");
    expect(links(page)).toContain("/pilot/people/me");
    expect(page.querySelector('[role="alert"]')?.textContent).toBe("Confirm that you are 21 or older first. Nothing was saved.");
    // One red button: the one that was pressed is still there.
    expect(page.querySelectorAll(".bg-primary")).toHaveLength(1);
    // The pressed button lost the focus while it was busy, so the reader goes on at the reason.
    expect(document.activeElement?.getAttribute("role")).toBe("alert");
    server.learn.members.get(ana)!.ageConfirmed = true;
    await press(page, "Mark as done");
    expect(await kept()).toBe(1);
    expect(page.querySelector('[role="alert"]')).toBeNull();
  });

  it.each([
    ["was too busy, which says nothing", 429, "We didn’t get a clear answer, so we don’t know if this was saved. Check the connection and send it again. Nothing is saved twice."],
    ["refused it without a reason", 403, "Terroir didn’t accept this, so nothing was saved. Reload the page and try again."],
  ])("says what it means when the server %s", async (_, status, words) => {
    const page = await open();
    server.turnAway = new Response(null, { status });
    await press(page, "Mark as done");
    expect(page.querySelector('[role="alert"]')?.textContent).toBe(words);
  });

  it("asks for nothing any more after a lost answer, once a newer read says that it is so", async () => {
    const page = await open();
    for (const [words, said] of [["Mark as done", "Done. It’s in your finished lessons."], ["Not done yet", "This lesson isn’t marked as done any more."]]) {
      server.loseNext = true;
      await press(page, words);
      expect(page.querySelector('[role="alert"]')?.textContent).toContain("we don’t know if this was saved");
      await comeBack();
      expect(page.querySelector('[role="alert"]')).toBeNull();
      expect(document.activeElement?.textContent).toBe(said);
    }
  });

  it("asks again who is here when the account was changed on this device", async () => {
    const page = await open();
    server.signedIn = mo;
    await press(page, "Mark as done");
    expect(server.reads).toHaveLength(3);
    expect(page.querySelector('[role="alert"]')).toBeNull();
    expect(await kept()).toBeNull();
  });

  it("offers the way to sign in when the session ended, and says nothing about a second try", async () => {
    const page = await open();
    server.signedIn = null;
    await press(page, "Mark as done");
    expect(page.querySelector('[role="alert"]')?.textContent).toBe("Sign in again to continue.");
    expect(links(page).some((href) => href?.startsWith("/login?next="))).toBe(true);
    expect(button(page, "Mark as done")).toBeDefined();
  });

  it("still shows it when the reader left the tab and came back before the answer", async () => {
    const page = await open();
    const [answer, read, newer] = [gate(), gate(), gate()];
    // What the server read before the lesson was marked.
    const before = await server.learn.as(ana).read({ view: "lesson", id });
    const old = Response.json({ version: 1, accountId: ana, view: "lesson", body: before.ok ? before.value : null });
    server.hold = answer.shut;
    await press(page, "Mark as done");
    server.nextRead = [read.shut.then(() => old), newer.shut.then(() => null)];
    await comeBack();
    // Nobody can use this part now, so its result waits for the focus.
    expect(page.querySelector('[inert] [aria-label="Your progress"]')).not.toBeNull();
    await answer.open();
    await read.open();
    expect(document.activeElement).toBe(document.body);
    await newer.open();
    expect(page.querySelector('[aria-label="Your progress"]')?.textContent).toContain("You finished this lesson on");
    expect(page.querySelector("[inert]")).toBeNull();
    expect(document.activeElement?.textContent).toBe("Done. It’s in your finished lessons.");
    // Once. After that it is where the person puts it.
    (document.activeElement as HTMLElement).blur();
    await comeBack();
    expect(document.activeElement).toBe(document.body);
  });

  it("gives the focus back to the button that had it before the reader left the tab", async () => {
    const page = await open();
    const read = gate();
    server.nextRead = [read.shut.then(() => null)];
    button(page, "Mark as done").focus();
    await comeBack();
    expect(document.activeElement).toBe(document.body);
    await read.open();
    expect(document.activeElement).toBe(button(page, "Mark as done"));
  });
});

describe("a lesson that changed after it was finished", () => {
  it("says what is new since, and moves the mark up to the new version", async () => {
    let day = 1;
    Object.assign(server.learn, { clock: () => Date.parse(`2027-01-0${day}T12:00:00Z`) });
    await revise(1, "An early change.");
    day = 2;
    await run(server.learn, ana, { kind: "finish", lessonId: id, version: 2 });
    day = 3;
    await revise(2, "A source was added.");
    const page = await open();
    const notice = page.querySelector("aside")!;
    expect([...notice.querySelectorAll("li")].map((note) => note.textContent)).toEqual(["A source was added."]);
    expect(notice.textContent).toContain(dayOf("2027-01-02T12:00:00Z"));
    expect(page.textContent).toContain(`You finished version 2 on ${dayOf("2027-01-02T12:00:00Z")}`);
    expect(button(page, "Not done yet")).toBeDefined();
    await press(page, "Mark the new version as done");
    expect(await kept()).toBe(3);
    expect(page.querySelector("aside")).toBeNull();
  });
});

describe("someone who can't mark it yet", () => {
  it("offers a visitor to sign in and come back, and keeps nothing", async () => {
    server.signedIn = null;
    const page = await open();
    expect(page.querySelector('a[href^="/login"]')?.getAttribute("href")).toBe(`/login?next=${encodeURIComponent(`/pilot/learn/lesson?id=${id}`)}`);
    expect(button(page, "Mark as done")).toBeUndefined();
  });

  it.each([["without a profile", () => { server.learn.members.delete(ana); }], ["that was turned off", () => { server.learn.members.get(ana)!.turnedOff = true; }]])("tells an account %s what it needs", async (_, change) => {
    change();
    const page = await open();
    expect(page.textContent).toContain("You need an active Terroir profile to mark this lesson as done.");
    expect(page.querySelector('a[href="/pilot/people/join"]')?.textContent).toBe("Set up or check your profile");
  });

  it("hides the mark while it is not known who is here, and starts over for someone else", async () => {
    await run(server.learn, ana, { kind: "finish", lessonId: id, version: 1 });
    await revise(1, "A source was added.");
    const page = await open();
    server.nextRead = ["lost"];
    await comeBack();
    for (const own of ['[aria-label="Your progress"]', "aside"]) expect(page.querySelector(own)?.closest(".invisible[inert][hidden]")).not.toBeNull();
    server.signedIn = mo;
    await comeBack();
    expect(page.textContent).not.toMatch(/You finished|after you finished/);
    expect(button(page, "Mark as done")).toBeDefined();
  });
});
