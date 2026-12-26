import { act } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { cleanup, mount } from "@/test/render";

import { ana, button, comeBack, content, fields, gate, links, mo, press, pretendLearn, publish, readable, run, settle, type, uuid, v2019, wine } from "../learn.test-helper";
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
    id = await publish(server.learn, { wines: [{ wineId: wine, editionId: v2019 }, { wineId: wine, editionId: null }] });
    const page = await open();
    await press(page, "Change it");
    expect(page.querySelector("h1")?.textContent).toBe("Why old vines matter");
    expect(fields(page, "Address, if it is online")[0].value).toBe("https://www.example.org/vines");
    await type(page, "Title", "Why old vines matter to us");
    const second = () => [...page.querySelectorAll("form li")].map((row) => row.textContent);
    expect(second()).toEqual(["Example Estate, Slope, 2019Take off", "Example Estate, SlopeTake off"]);
    await press(page, "Take off");
    expect(second()[0]).toBe("Example Estate, Slope, 2019Taken offPut back");
    expect(page.querySelector('[aria-label="Put back Example Estate, Slope, 2019"]')).not.toBeNull();
    await press(page, "Publish this version");
    expect(document.activeElement).toBe(fields(page, "What you changed")[0]);
    await type(page, "What you changed", "A better title.");
    await press(page, "Publish this version");
    expect(server.sent[0].command).toMatchObject({ kind: "revise", lessonId: id, expectedVersion: 1, note: "A better title.", content: { wines: [{ wineId: wine, editionId: null }] } });
    expect(page.querySelector("h1")?.textContent).toBe("Why old vines matter to us");
    expect(page.textContent).toContain("Your changes are published.");
    expect(page.textContent).toContain("Version 2, changed");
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
    expect(page.textContent).toContain("Nothing in the lesson was different, so there is no new version.");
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

  it("sends the same version again under the same key after a request that never arrived, and another lesson under its own", async () => {
    const other = await publish(server.learn, { title: "Another lesson" }), { fetch } = globalThis;
    let keys: string[] = [];
    vi.stubGlobal("fetch", async (address: string, init: RequestInit = {}) => {
      if (init.method !== "POST") return fetch(address, init);
      keys = [...keys, JSON.parse(String(init.body)).operationKey];
      throw new TypeError("Failed to fetch");
    });
    for (const lessonId of [id, other]) {
      const page = await open(lessonId);
      await press(page, "Change it");
      await type(page, "What you changed", "The title.");
      await type(page, "Title", "Mine");
      await press(page, "Publish this version");
      expect(page.querySelector("[role=alert]")?.textContent).toContain("Nothing is saved twice.");
      await cleanup();
    }
    vi.stubGlobal("fetch", fetch);
    const page = await open();
    await press(page, "Go on with your changes");
    await press(page, "Publish this version");
    expect(new Set(keys).size).toBe(2);
    expect(server.sent.map(({ operationKey }) => operationKey)).toEqual([keys[0]]);
    expect(page.querySelector("h1")?.textContent).toBe("Mine");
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
    const page = await loseOne(), seen: (string | null)[] = [];
    HTMLElement.prototype.scrollIntoView = function scrolled(this: HTMLElement) { seen.push(this.textContent); };
    await press(page, "Close and keep my words");
    delete (HTMLElement.prototype as Partial<HTMLElement>).scrollIntoView;
    expect(seen).toEqual([document.activeElement?.textContent]);
    expect(document.activeElement?.textContent).toBe("What you typed is kept in this tab until you close it or sign out. It may have been published all the same, so look at the lesson.");
    expect(page.textContent).toContain("Version 2, changed");
    expect(page.querySelector("h1")?.textContent).toBe("Mine");
  });

  it("may be out also when the lesson is gone since, and then there is no lesson to look at", async () => {
    const page = await loseOne();
    server.learn.hidden.add(id);
    await comeBack();
    await press(page, "Close and keep my words");
    expect(document.activeElement?.textContent).toBe("What you typed is kept in this tab until you close it or sign out. It may have been published all the same.");
  });

  it("isn't called published when the lesson was hidden meanwhile", async () => {
    const page = await loseOne();
    server.learn.hidden.add(id);
    const answer = gate();
    server.nextRead = [Promise.resolve(null), answer.shut.then(() => null)];
    await press(page, "Publish this version");
    expect(page.querySelector("form [role=alert]")?.textContent).toBe("This was published before, and it was removed or hidden since. Nothing new was published. What you typed is still here.");
    await answer.open();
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

  it("is named as possibly the writer's own once they typed more", async () => {
    const page = await loseOne();
    await type(page, "Title", "Mine too");
    // Nobody has asked for the lesson since, so the server says it.
    await press(page, "Publish this version");
    const said = page.querySelector<HTMLElement>("[role=alert]")!;
    expect(said.textContent).toContain("Version 2 came out while you were writing. It may be the one you sent.The title.");
    expect(document.activeElement).toBe(said);
    await press(page, "Go on with my words");
    await press(page, "Close and keep my words");
    expect(document.activeElement?.textContent).toBe("What you typed is kept in this tab until you close it or sign out.");
    await press(page, "Go on with your changes");
    await press(page, "Publish this version");
    expect(page.querySelector("h1")?.textContent).toBe("Mine too");
    expect(page.textContent).toContain("Version 3, changed");
  });
});

describe("a tab that came along with pasted words", () => {
  it("goes out as a space, also in what the writer says they changed", async () => {
    const page = await open();
    await press(page, "Change it");
    await type(page, "Title", "A\tnew title");
    await type(page, "What you changed", " The\ttitle. ");
    await press(page, "Publish this version");
    expect(server.sent[0].command).toMatchObject({ note: "The title.", content: { title: "A new title" } });
    expect(page.querySelector("h1")?.textContent).toBe("A new title");
  });
});

describe("a press after a lost answer with a field missing", () => {
  it("says that this was not sent, and that the first may be out", async () => {
    const page = await open();
    await press(page, "Change it");
    await type(page, "Title", "Mine");
    await type(page, "What you changed", "The title.");
    server.loseNext = true;
    await press(page, "Publish this version");
    await type(page, "What you changed", "");
    await press(page, "Publish this version");
    expect([...page.querySelectorAll("[role=alert]")].map((one) => one.textContent)).toEqual(["What you sent before may be published already. You see it before this takes its place.", "This was not sent. Check the fields marked above."]);
  });
});

describe("a change that never arrived", () => {
  it("is someone else's version by the time it is sent again", async () => {
    const page = await open(), { fetch } = globalThis;
    await press(page, "Change it");
    await type(page, "Title", "Mine");
    await type(page, "What you changed", "The title.");
    vi.stubGlobal("fetch", async () => { throw new TypeError("Failed to fetch"); });
    await press(page, "Publish this version");
    vi.stubGlobal("fetch", fetch);
    await revise(id, 1, "Their summary.");
    await press(page, "Publish this version");
    expect(page.querySelector("[role=alert]")?.textContent).toContain("Version 2 came out while you were writing.Their summary.Read it");
  });
});

describe("a wine that is gone", () => {
  it("is marked in the form, and can be taken off and put back", async () => {
    id = await publish(server.learn, { wines: [{ wineId: wine, editionId: v2019 }] });
    const page = await open();
    await press(page, "Change it");
    await type(page, "Title", "Mine");
    await type(page, "What you changed", "The title.");
    server.learn.wines.get(wine)!.hidden = true;
    await press(page, "Publish this version");
    expect(page.querySelector("[role=alert]")?.textContent).toBe("We can’t find one of these wines any more, so nothing was published. Take it off, then publish again.");
    expect(page.querySelector("form li")?.textContent).toBe("Example Estate, Slope, 2019The lesson doesn’t show this one any more.Take off");
    // Safari gives a pressed button no focus, and the page would jump back to the words above it.
    const button = page.querySelector<HTMLElement>("form li button")!;
    await act(async () => { (document.activeElement as HTMLElement).blur(); button.click(); });
    expect(document.activeElement).toBe(document.body);
    // Closing and opening keeps it, so that it can still be put back.
    await press(page, "Close and keep my words");
    await press(page, "Go on with your changes");
    await press(page, "Put back");
    await press(page, "Take off");
    await press(page, "Publish this version");
    expect(page.querySelector("h1")?.textContent).toBe("Mine");
  });
});

describe("a wine whose page was merged into another", () => {
  it("is not marked, because the lesson still shows it", async () => {
    id = await publish(server.learn, { wines: [{ wineId: wine, editionId: v2019 }] });
    const page = await open(), [other, vintage] = [uuid(61), uuid(71)];
    await press(page, "Change it");
    server.learn.wines.set(other, { ...server.learn.wines.get(wine)!, editions: { [vintage]: 2019 } });
    server.learn.wines.get(wine)!.mergedInto = other;
    await comeBack();
    expect(page.querySelector("form li")?.textContent).toBe("Example Estate, Slope, 2019Take off");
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
    const answer = gate(), { fetch } = globalThis;
    vi.stubGlobal("fetch", async (address: string, init?: RequestInit) => {
      if (address.includes("authoring")) await answer.shut;
      return fetch(address, init);
    });
    await comeBack();
    expect(page.textContent).toContain("We can't find that lesson.");
    expect(seen(page)).toEqual([]);
    await answer.open();
    expect(seen(page)).toEqual([]);
    expect(page.textContent).not.toContain("still in this tab");
    expect(button(page, SEE)).toBeUndefined();
  });

  it("stay in an open form when this device can't keep them", async () => {
    vi.stubGlobal("sessionStorage", { length: 0, key: () => null, getItem: () => null, setItem: () => { throw new Error("Full."); }, removeItem: () => undefined, clear: () => undefined });
    const page = await open();
    await press(page, "Change it");
    await type(page, "Title", "Mine");
    server.learn.hidden.add(id);
    await comeBack();
    expect(seen(page)[0]).toBe("Mine");
  });

  it("are named to a writer who was signed out while the lesson went", async () => {
    const page = await open();
    await press(page, "Change it");
    await type(page, "Title", "Mine");
    server.learn.hidden.add(id);
    server.signedIn = null;
    await comeBack();
    expect(seen(page)).toEqual([]);
    expect(page.querySelector('[role="alert"]')?.textContent).toContain("The lesson you were writing is still in this tab.");
    expect(button(page, SEE)).toBeUndefined();
  });

  it("are kept, and called neither lost nor unpublishable for good, while the age answer is missing", async () => {
    const page = await open();
    await press(page, "Change it");
    await type(page, "Title", "Mine");
    server.learn.members.get(mo)!.ageConfirmed = false;
    await comeBack();
    expect(seen(page)[0]).toBe("Mine");
    expect(page.querySelector("form")?.textContent).toContain("You can’t publish this right now.");
    await press(page, "Close and keep my words");
    expect(page.textContent).toContain("What you wrote for it is still in this tab.");
    expect(page.textContent).not.toContain("any more");
    server.learn.members.get(mo)!.ageConfirmed = true;
    await comeBack();
    expect(button(page, "Go on with your changes")).toBeDefined();
  });

  it("are named, with a way to try again, when it can't be read who is here once the lesson is gone", async () => {
    const page = await open();
    await press(page, "Change it");
    await type(page, "Title", "Mine");
    server.learn.hidden.add(id);
    const alerts = () => [...page.querySelectorAll("[role=alert]")].filter((one) => one.closest("[inert]") === null).length;
    server.lost = ["lessons"];
    await comeBack();
    expect(seen(page)).toEqual([]);
    expect(page.textContent).toContain("The lesson you are writing is still here.");
    expect(alerts()).toBe(2);
    server.lost = ["lesson", "lessons"];
    await comeBack();
    expect(alerts()).toBe(1);
    server.lost = [];
    await press(page, "Try again");
    expect(seen(page)[0]).toBe("Mine");
  });

  it("can be read by a writer whose account was turned off when the lesson went", async () => {
    await closeWithWords();
    await cleanup();
    server.learn.hidden.add(id);
    server.learn.members.get(mo)!.turnedOff = true;
    const page = await open();
    await press(page, SEE);
    expect(seen(page)[0]).toBe("Mine");
  });

  it("are named as lost on a device that keeps nothing, also when the answers take a moment", async () => {
    vi.stubGlobal("sessionStorage", { length: 0, key: () => null, getItem: () => null, setItem: () => { throw new Error("Full."); }, removeItem: () => undefined, clear: () => undefined });
    const page = await open(), { fetch } = globalThis;
    vi.stubGlobal("fetch", async (address: string, init?: RequestInit) => { await new Promise((done) => setTimeout(done, 5)); return fetch(address, init); });
    await press(page, "Change it");
    await type(page, "Title", "Mine");
    server.learn.hidden.add(id);
    server.signedIn = null;
    await comeBack();
    for (let n = 0; n < 50 && !page.textContent.includes("You’re signed out."); n += 1) await settle();
    expect(page.textContent).toContain("This device couldn’t keep the lesson you were writing, so it is gone.");
  });

  it("go with the lesson also when the writer opened the form while it was being removed", async () => {
    const page = await open(), answer = gate();
    await press(page, "Remove this lesson");
    server.hold = answer.shut;
    await press(page, "Remove for good");
    await press(page, "Change it");
    await type(page, "Title", "Mine");
    await answer.open();
    expect(page.textContent).toBe("All lessonsLessonThe lesson is removed.");
    expect(sessionStorage.length).toBe(0);
  });

  it("go with the lesson also when it was read as gone before the answer to the removal came", async () => {
    const page = await open(), answer = gate();
    await press(page, "Remove this lesson");
    server.hold = answer.shut;
    await press(page, "Remove for good");
    await press(page, "Change it");
    await type(page, "Title", "Mine");
    await comeBack();
    expect(readable(page)).toContain("You can’t change this lesson any more.");
    await answer.open();
    expect(readable(page)).toBe("All lessonsLessonThe lesson is removed.We can't find that lesson. It may have been removed.See all lessons");
    expect(sessionStorage.length).toBe(0);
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

  it("says why a link is held while the form can't be seen", async () => {
    const page = await open(), answer = gate();
    await press(page, "Change it");
    await type(page, "Title", "Mine");
    await type(page, "What you changed", "The title.");
    server.hold = answer.shut;
    await press(page, "Publish this version");
    server.lost = ["lesson"];
    await comeBack();
    const leave = () => act(async () => page.querySelector<HTMLElement>("a")!.click());
    expect(readable(page)).not.toContain("is still being sent");
    await leave();
    expect(readable(page)).toContain("The lesson you are writing is still here. You see it again as soon as this page loads.This lesson is still being sent. Wait for the answer, then leave.");
    expect(page.textContent!.split("is still being sent")).toHaveLength(2);
    server.lost = [];
    await answer.open();
    await cleanup();
    vi.stubGlobal("sessionStorage", { length: 0, key: () => null, getItem: () => null, setItem: () => { throw new Error("Full."); }, removeItem: () => undefined, clear: () => undefined });
    const other = await open();
    await press(other, "Change it");
    await type(other, "Title", "Mine too");
    server.lost = ["lesson"];
    await comeBack();
    await act(async () => other.querySelector<HTMLElement>("a")!.click());
    expect(readable(other)).toContain("This device can’t keep what you typed. Wait for this page to load, or reload it to throw that away.");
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
  });

  it("leaves nothing hidden and warns about nobody when its own version comes back first", async () => {
    const page = await open(), check = gate();
    await press(page, "Change it");
    await type(page, "Title", "Mine");
    // Out of use while it is asked who is here, and in its place all the time.
    server.nextRead = [check.shut.then(() => null)];
    await comeBack();
    expect(page.querySelector("form")!.closest("[inert]:not([hidden])")).not.toBeNull();
    expect(page.textContent).not.toContain("is still here");
    await check.open();
    await type(page, "What you changed", "The title.");
    const answer = gate();
    server.hold = answer.shut;
    await press(page, "Publish this version");
    await comeBack();
    expect(page.textContent).not.toContain("came out while you were writing");
    await answer.open();
    expect(page.querySelector("h1")?.textContent).toBe("Mine");
    expect(page.querySelector("[inert]")).toBeNull();
    expect(button(page, "Change it")).toBeDefined();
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
    await comeBack();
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

  it("a writer still reads that their words for a lesson that is gone are kept", async () => {
    const page = await open();
    await press(page, "Change it");
    await type(page, "Title", "Mine");
    await press(page, "Close and keep my words");
    server.learn.hidden.add(id);
    await comeBack();
    expect(readable(page)).toContain("What you wrote for it is still in this tab.");
    const see = button(page, "See what you wrote"), answer = gate();
    see.focus();
    server.nextRead = [1, 2].map(() => answer.shut.then(() => null));
    await comeBack();
    expect(see.closest("[inert]:not([hidden])")).not.toBeNull();
    await answer.open();
    expect(document.activeElement).toBe(see);
    drop();
    await comeBack();
    expect(readable(page)).toContain("What you typed is kept in this tab.");
    expect(readable(page)).not.toContain("What you wrote");
  });

  it("a writer still reads that the lesson may be removed", async () => {
    const page = await open();
    await press(page, "Remove this lesson");
    server.turnAway = new Response(null, { status: 500 });
    await press(page, "Remove for good");
    drop();
    await comeBack();
    expect(readable(page)).toContain("We don’t know yet if the lesson was removed.");
    server.lost = [];
    await comeBack();
    await press(page, "Remove for good");
    expect(readable(page)).toBe("All lessonsLessonThe lesson is removed.");
    // And there is a way on when that page can't be read again.
    drop();
    await comeBack();
    expect(readable(page)).toBe("All lessonsLessonWe couldn’t load this. Check the connection, then try again.Try again");
  });
});
