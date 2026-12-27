import { act } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { cleanup, mount } from "@/test/render";

import { ana, button, comeBack, content, fields, gate, holdReads, links, mo, press, pretendLearn, publish, readable, run, scrolledWords, settle, type, v2019, wine } from "../learn.test-helper";
import { LessonReader } from "../lesson/lesson-reader";

const router = vi.hoisted(() => ({ replace: () => undefined }));
vi.mock("next/navigation", () => ({ useRouter: () => router }));

let server: ReturnType<typeof pretendLearn>, id: string;
beforeEach(async () => { server = pretendLearn(mo); id = await publish(server.learn); });
afterEach(async () => {
  await cleanup();
  sessionStorage.clear();
  window.dispatchEvent(new Event("terroir:session-changed"));
  vi.unstubAllGlobals();
});

async function open(lessonId = id) {
  const shown = await mount(<LessonReader id={lessonId} />);
  await settle();
  return shown;
}
const revise = (lessonId: string, expectedVersion: number, note: string) =>
  run(server.learn, mo, { kind: "revise", lessonId, expectedVersion, note, content: content({ summary: note }) });

describe("changing a lesson", () => {
  it("starts from the newest words, asks what changed, and shows the new version", async () => {
    await revise(id, 1, "A first change.");
    const page = await open();
    await press(page, "Change it");
    expect(document.activeElement?.textContent).toBe("Change this lesson");
    expect(page.querySelector("h1")?.textContent).toBe("Why old vines matter");
    expect(fields(page, "What it is about, in one line")[0].value).toBe("A first change.");
    await type(page, "Title", "Why old vines matter to us");
    await type(page, "What you changed", "A better title.");
    await press(page, "Publish this version");
    expect(server.sent[0].command).toMatchObject({ kind: "revise", lessonId: id, expectedVersion: 2, note: "A better title." });
    expect(page.querySelector("h1")?.textContent).toBe("Why old vines matter to us");
    expect(document.activeElement?.textContent).toBe("Your changes are published.");
    expect(page.textContent).toContain("Version 3, changed");
  });

  it("doesn't show the old words under what was just published", async () => {
    const page = await open();
    await press(page, "Change it");
    await type(page, "Title", "Mine");
    await type(page, "What you changed", "The title.");
    server.lost = ["lesson"];
    await press(page, "Publish this version");
    expect(page.textContent).toContain("Your changes are published.");
    expect(page.textContent).not.toContain("Why old vines matter");
    expect(button(page, "Change it")).toBeUndefined();
    server.lost = [];
    await press(page, "Try again");
    expect(page.querySelector("h1")?.textContent).toBe("Mine");
  });

  it("says so when nothing in it was different", async () => {
    const page = await open();
    await press(page, "Change it");
    await type(page, "What you changed", "Nothing much.");
    await press(page, "Publish this version");
    expect(page.textContent).toContain("Nothing in the lesson was different, so nothing was published.");
    expect(page.textContent).toContain("Version 1, published");
  });

  it("shows what someone else published meanwhile, and replaces it only after the person says so", async () => {
    const page = await open();
    await press(page, "Change it");
    await type(page, "Title", "Mine");
    await type(page, "What you changed", "My title.");
    await revise(id, 1, "Their summary.");
    await press(page, "Publish this version");
    expect(page.querySelector("[role=alert]")?.textContent).toContain("Version 2 came out while you were writing.Their summary.Read it");
    // Also after the form was closed and opened again.
    await press(page, "Close and keep my words");
    await press(page, "Go on with your changes");
    expect(page.querySelector("[role=alert]")?.textContent).toContain("Version 2 came out while you were writing.Their summary.Read it");
    expect(button(page, "Publish this version")).toBeUndefined();
    expect(fields(page, "Title")[0].value).toBe("Mine");
    await press(page, "Go on with my words");
    expect(page.querySelector("[role=alert]")).toBeNull();
    // Not Publish, which a held Enter would press too.
    expect(document.activeElement?.textContent).toBe("Change this lesson");
    await press(page, "Publish this version");
    expect(server.sent.at(-1)?.command).toMatchObject({ expectedVersion: 2 });
    expect(page.querySelector("h1")?.textContent).toBe("Mine");
  });

  it("goes on at that also for someone who was at the button to publish when they came back to the tab", async () => {
    const page = await open();
    await press(page, "Change it");
    await type(page, "What you changed", "Mine.");
    await revise(id, 1, "Theirs.");
    button(page, "Publish this version").focus();
    await comeBack();
    expect(document.activeElement?.textContent).toContain("Version 2 came out while you were writing.");
  });
});

describe("a change whose answer was lost", () => {
  async function loseOne() {
    const page = await open();
    await press(page, "Change it");
    await type(page, "Title", "Mine");
    await type(page, "What you changed", "The title.");
    server.loseNext = true;
    await press(page, "Publish this version");
    expect(page.querySelector("[role=alert]")?.textContent).toContain("Nothing is saved twice.");
    return page;
  }

  it("may be out, so closing the form says that and shows the lesson as it is now", async () => {
    const page = await loseOne(), seen = scrolledWords();
    await press(page, "Close and keep my words");
    expect(seen).toEqual([document.activeElement?.textContent]);
    expect(document.activeElement?.textContent).toBe("What you typed is kept in this tab until you close it or sign out. It may have been published all the same, so look at the lesson.");
    expect(page.textContent).toContain("Version 2, changed");
    expect(page.querySelector("h1")?.textContent).toBe("Mine");
  });

  it("is sent again as it was, also when its own version is on the page by now", async () => {
    const page = await loseOne();
    await comeBack();
    expect(page.textContent).not.toContain("came out while you were writing");
    await press(page, "Close and keep my words");
    await cleanup();
    const later = await open();
    await press(later, "Go on with your changes");
    await press(later, "Publish this version");
    expect(server.sent).toHaveLength(2);
    expect(server.sent[1]).toEqual(server.sent[0]);
    expect(later.textContent).toContain("Your changes are published.");
    expect(later.textContent).toContain("Version 2, changed");
    expect(button(later, "Change it")).toBeDefined();
  });

  it("is told from what someone else published after it, before the writer sends anything again", async () => {
    const page = await loseOne();
    await revise(id, 2, "Theirs.");
    await comeBack();
    expect(page.querySelector("form [role=alert]")?.textContent).toContain("Version 3 came out while you were writing. One of these changes may be the one you sent.Theirs.The title.");
    expect(button(page, "Publish this version")).toBeUndefined();
    await press(page, "Go on with my words");
    await press(page, "Publish this version");
    expect(server.sent.at(-1)?.command).toMatchObject({ expectedVersion: 3 });
    expect(page.textContent).toContain("Version 4, changed");
  });
});

describe("words for a lesson that the writer can't change any more", () => {
  const SEE = "See what you wrote";
  async function closeWithWords() {
    const page = await open();
    await press(page, "Change it");
    await type(page, "Title", "Mine");
    await press(page, "Close and keep my words");
    return page;
  }
  /** What a person can see: a browser draws nothing of a part that is hidden or can't be used. */
  const seen = (page: Element) => [...page.querySelectorAll("input")].filter((one) => one.closest("[inert]") === null).map(({ value }) => value);

  it("can be read and thrown away while the lesson is there", async () => {
    expect(button(await closeWithWords(), SEE)).toBeUndefined();
    await cleanup();
    server.learn.members.get(mo)!.moderator = false;
    const page = await open();
    expect(button(page, "Go on with your changes")).toBeUndefined();
    await press(page, SEE);
    expect(seen(page)[0]).toBe("Mine");
    expect(button(page, "Publish this version")).toBeUndefined();
    expect(page.textContent).toContain("You can’t change this lesson any more. Copy what you want to keep.");
    await press(page, "Throw away");
    await press(page, "Throw it away");
    expect(button(page, SEE)).toBeUndefined();
  });

  it("can be read and thrown away when the lesson is gone, also after a reload", async () => {
    id = await publish(server.learn, { wines: [{ wineId: wine, editionId: v2019 }] });
    await closeWithWords();
    server.learn.hidden.add(id);
    await cleanup();
    const page = await open();
    expect(page.textContent).toContain("We can't find that lesson.");
    await press(page, SEE);
    expect(page.querySelector("h1")?.textContent).toBe("Lesson");
    expect(seen(page)[0]).toBe("Mine");
    expect(page.querySelector("form li")?.textContent).toBe("Example Estate, Slope, 2019Take off");
    await press(page, "Close and keep my words");
    expect(document.activeElement?.textContent).toBe("What you typed is kept in this tab until you close it or sign out.");
    await press(page, SEE);
    await press(page, "Throw away");
    await press(page, "Throw it away");
    expect(document.activeElement?.textContent).toBe("What you typed is thrown away.");
    expect(button(page, SEE)).toBeUndefined();
    expect(sessionStorage.length).toBe(0);
  });

  it("are shown to nobody before the server says who is here, once the lesson is gone", async () => {
    const page = await open();
    await press(page, "Change it");
    await type(page, "Title", "Mine");
    for (const gone of [true, false, true]) {
      server.learn.hidden[gone ? "add" : "delete"](id);
      await comeBack();
      expect(seen(page)[0]).toBe("Mine");
      if (!gone) expect(page.textContent).not.toContain("We can't find that lesson.");
    }
    server.learn.hidden.delete(id);
    await comeBack();
    // Someone else signed in elsewhere, and this tab was not told. It hears that the lesson is gone before it hears who is here.
    server.learn.hidden.add(id);
    server.signedIn = ana;
    const answer = holdReads("lessons");
    await comeBack();
    expect(page.textContent).toContain("We can't find that lesson.");
    expect(seen(page)).toEqual([]);
    await answer.open();
    expect(seen(page)).toEqual([]);
    expect(page.textContent).not.toContain("still in this tab");
    expect(button(page, SEE)).toBeUndefined();
  });

  it("go with the lesson when the writer removes it", async () => {
    const page = await closeWithWords();
    await press(page, "Remove this lesson");
    server.learn.members.get(mo)!.suspended = true;
    await press(page, "Remove for good");
    expect(button(page, "Go on with your changes")).toBeDefined();
    expect(sessionStorage.length).toBe(1);
    server.learn.members.get(mo)!.suspended = false;
    await press(page, "Remove for good");
    expect(page.textContent).toBe("All lessonsLessonThe lesson is removed.");
    expect(sessionStorage.length).toBe(0);
  });
});

describe("a change that is open when the writer comes back to the tab", () => {
  it("stays with its words when a moderator hid the lesson, and is gone for someone else", async () => {
    const page = await open();
    await press(page, "Change it");
    await type(page, "Title", "Mine");
    server.learn.hidden.add(id);
    await comeBack();
    expect(fields(page, "Title")[0].closest("[inert]") === null).toBe(true);
    expect(fields(page, "Title")[0].value).toBe("Mine");
    expect(page.textContent).toContain("We can't find that lesson.");
    expect(page.textContent).toContain("You can’t change this lesson any more. Copy what you want to keep.");
    server.signedIn = ana;
    await act(async () => { window.dispatchEvent(new Event("terroir:session-changed")); });
    await settle();
    expect(fields(page, "Title")).toEqual([]);
  });

  it("stays with its words when the writer may not change the lesson any more", async () => {
    const page = await open();
    await press(page, "Change it");
    await type(page, "Title", "Mine");
    server.learn.members.get(mo)!.moderator = false;
    await comeBack();
    expect(fields(page, "Title")[0].value).toBe("Mine");
    expect(page.querySelector('[role="alert"]')?.textContent).toBe("You can’t change this lesson any more. Copy what you want to keep.");
    expect(button(page, "Publish this version")).toBeUndefined();
  });

  it("tells a writer whose sign-in ended that the words are still there", async () => {
    const page = await open();
    await press(page, "Change it");
    await type(page, "Title", "Mine");
    server.signedIn = null;
    await comeBack();
    expect(fields(page, "Title")).toEqual([]);
    expect(page.querySelector('[role="alert"]')?.textContent).toContain("The lesson you were writing is still in this tab.");
    expect(links(page).some((href) => href?.startsWith("/login?next="))).toBe(true);
    // Also when the lesson itself is refused.
    vi.stubGlobal("fetch", async () => Response.json({ message: "Sign in again." }, { status: 401 }));
    await comeBack();
    expect(page.querySelector("article")).toBeNull();
    expect(readable(page)).toContain("The lesson you were writing is still in this tab.");
  });

  it("doesn't tell the next person what the last one did", async () => {
    const page = await open();
    await press(page, "Change it");
    await press(page, "Close");
    expect(document.activeElement?.textContent).toBe("The form is closed.");
    // Nor while it is asked who is here.
    const answer = gate();
    server.nextRead = [answer.shut.then(() => null)];
    await comeBack();
    expect(button(page, "Change it").closest("[inert]")).not.toBeNull();
    expect([...page.querySelectorAll("p")].find((line) => line.textContent === "The form is closed.")?.closest("[inert]")).not.toBeNull();
    await answer.open();
    expect(button(page, "Change it").closest("[inert]")).toBeNull();
    server.signedIn = ana;
    await comeBack();
    await settle();
    expect(page.textContent).not.toContain("The form is closed.");
    expect(button(page, "Mark as done")).toBeDefined();
  });
});

describe("without a connection", () => {
  const drop = () => { server.lost = ["lesson", "lessons", "authoring"]; };

  it("a writer still reads that what they typed is kept, and that their changes may be out", async () => {
    const page = await open();
    await press(page, "Change it");
    await type(page, "Title", "Mine");
    await press(page, "Close and keep my words");
    drop();
    await comeBack();
    expect(readable(page)).toContain("What you typed is kept in this tab.");
    expect(readable(page)).not.toMatch(/Mine|don’t know yet/);
    server.lost = [];
    await comeBack();
    expect(readable(page)).not.toContain("What you typed is kept in this tab.");
    await press(page, "Go on with your changes");
    await type(page, "What you changed", "The title.");
    server.loseNext = true;
    await press(page, "Publish this version");
    drop();
    await comeBack();
    expect(readable(page)).toContain("You see it again as soon as this page loads.We don’t know yet if your changes were published.");
    server.lost = [];
    await press(page, "Try again");
    expect(readable(page)).not.toContain("as soon as this page loads");
    await press(page, "Close and keep my words");
    expect(readable(page)).toContain("It may have been published all the same, so look at the lesson.");
    drop();
    await comeBack();
    expect(readable(page)).toContain("What you typed is kept in this tab.We don’t know yet if your changes were published.");
    server.lost = [];
    await comeBack();
    await press(page, "Go on with your changes");
    await press(page, "Publish this version");
    expect(readable(page)).toContain("Your changes are published.");
    drop();
    await comeBack();
    expect(readable(page)).not.toMatch(/What you typed|know yet/);
  });
});
