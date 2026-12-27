import { act } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { requestWorkspaceNavigation } from "@/lib/pilot/navigation-events";
import { cleanup, mount } from "@/test/render";

import { ana, button, comeBack, estate, fields, focusedWords, gate, holdReads, keepNothing, links, mo, press, pretendLearn, publish, readable, scrolledWords, settle, type } from "../learn.test-helper";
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
  await type(page, "Text", "A little air gets in.");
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
const alerts = (page: Element) => [...page.querySelectorAll('[role="alert"]')].map((one) => one.textContent);
const problemOf = (field: Element) => document.getElementById(field.getAttribute("aria-describedby")?.split(" ").at(-1) ?? "")?.textContent;

describe("writing a lesson", () => {
  it("publishes it for the one the person chose, and opens it", async () => {
    server.learn.producers.get(estate)!.team[mo] = "manager";
    const page = await write(), focused = focusedWords();
    await fill(page);
    expect([...page.querySelector("select")!.options].map(({ text }) => text)).toEqual(["Terroir", "Example Estate"]);
    await choose(page, estate);
    await press(page, "Publish");
    expect(server.sent[0].command).toMatchObject({ author: { kind: "producer", pageId: estate }, content: { title: "Why cork matters" } });
    const { value } = await server.learn.as(null).read({ view: "lessons" }) as { value: { rows: { lessonId: string }[] } };
    expect(router.push).toHaveBeenCalledWith(`/pilot/learn/lesson?id=${value.rows[0].lessonId}`);
    expect(sessionStorage.length).toBe(0);
    // Until the lesson is open there is nothing left to press a second time.
    expect(button(page, "Publish")).toBeUndefined();
    expect(focused.at(-1)).toBe("Your lesson is published.");
  });

  it("asks who an open lesson is from when its writer has lost that page", async () => {
    server.learn.producers.get(estate)!.team[mo] = "manager";
    const page = await write();
    await fill(page);
    await choose(page, estate);
    delete server.learn.producers.get(estate)!.team[mo];
    await press(page, "Publish");
    expect(alerts(page)).toEqual(["You can't write or change this lesson. Nothing was saved."]);
    const choice = page.querySelector("select")!;
    expect(choice.selectedOptions[0].text).toBe("Choose");
    // That was about the other one.
    await choose(page, "terroir");
    expect(alerts(page)).toEqual([]);
    server.learn.producers.get(estate)!.team[mo] = "manager";
    await comeBack();
    await choose(page, estate);
    delete server.learn.producers.get(estate)!.team[mo];
    await comeBack();
    await press(page, "Publish");
    expect(server.sent).toHaveLength(1);
    expect(document.activeElement).toBe(choice);
    expect([problemOf(choice), choice.selectedOptions[0].text]).toEqual(["Choose who this lesson is from.", "Choose"]);
    await choose(page, "terroir");
    // The field stays, with the focus, although there is nothing left to choose.
    expect(document.activeElement).toBe(choice);
    await press(page, "Publish");
    expect(server.sent[1].command).toMatchObject({ author: { kind: "terroir" } });
  });

  it("isn't offered any more once publishing it said that its writer may write for nobody", async () => {
    server.learn.members.get(mo)!.moderator = false;
    server.learn.producers.get(estate)!.team[mo] = "manager";
    const page = await write();
    await fill(page);
    delete server.learn.producers.get(estate)!.team[mo];
    await press(page, "Publish");
    expect(alerts(page)).toEqual(["You can't write or change this lesson. Nothing was saved.", "You can’t write lessons any more. Copy what you want to keep."]);
    expect(button(page, "Publish")).toBeUndefined();
    await press(page, "Close and keep my words");
    expect(page.textContent).not.toContain("You write for");
    expect(button(page, "See the lesson you were writing")).toBeDefined();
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
    // The same words are said again, and the focus is on them.
    await press(page, "Go on with your new lesson");
    await press(page, "Close and keep my words");
    expect(document.activeElement?.textContent).toBe("What you typed is kept in this tab until you close it or sign out.");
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

  it("says what became of it, and no old news about a lesson that was removed before", async () => {
    server.learn.hidden.add(await publish(server.learn));
    const page = await open();
    await press(page, "Your lessons");
    await press(page, "Remove this lesson");
    server.loseNext = true;
    await press(page, "Remove for good");
    await press(page, "Write a lesson");
    await type(page, "Title", "Mine");
    await comeBack();
    await press(page, "Close and keep my words");
    expect(document.activeElement?.textContent).toBe("What you typed is kept in this tab until you close it or sign out.");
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

  it("sends the same words again under the same key after an answer that was lost, also after a reload", async () => {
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
  it("can be sent again as it was by a writer who has lost the page it is from", async () => {
    server.learn.producers.get(estate)!.team[mo] = "manager";
    const page = await write();
    await fill(page);
    await choose(page, estate);
    server.loseNext = true;
    await press(page, "Publish");
    delete server.learn.producers.get(estate)!.team[mo];
    await comeBack();
    await press(page, "Publish");
    expect(server.sent[1]).toEqual(server.sent[0]);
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

  it("says that it may be out also to a writer who can't send it again", async () => {
    const page = await loseOne();
    server.learn.members.get(mo)!.moderator = false;
    await comeBack();
    expect(alerts(page)).toEqual(["You can’t write lessons any more. Copy what you want to keep.", "What you sent before may be published already."]);
  });

  it("brings what came of it into view", async () => {
    const page = await write();
    await type(page, "Title", "Mine");
    const seen = scrolledWords();
    await press(page, "Close and keep my words");
    expect(seen).toEqual(["What you typed is kept in this tab until you close it or sign out."]);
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

  it("leads to its title someone who tried again, or was at words that are gone", async () => {
    const page = await write();
    await fill(page);
    (document.activeElement as HTMLElement).blur();
    server.lost = ["authoring"];
    await comeBack();
    server.lost = [];
    await press(page, "Try again");
    expect(document.activeElement).toBe(page.querySelector("form h2"));
    server.loseNext = true;
    await press(page, "Publish");
    expect(document.activeElement).toBe(page.querySelector("form [role=alert]"));
    server.learn.members.get(mo)!.moderator = false;
    await comeBack();
    expect(document.activeElement).toBe(page.querySelector("form h2"));
    // Once.
    (document.activeElement as HTMLElement).blur();
    await comeBack();
    expect(document.activeElement).toBe(document.body);
  });

  it("says why a link is held while the form can't be seen", async () => {
    keepNothing();
    const page = await write(), held = "This device can’t keep what you typed. Wait for this page to load, or reload it to throw that away.";
    await type(page, "Title", "Mine");
    server.lost = ["lessons", "authoring"];
    await comeBack();
    expect(readable(page)).not.toContain(held);
    await act(async () => { expect(requestWorkspaceNavigation("/pilot/home")).toBe(false); });
    expect(readable(page)).toContain(held);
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

  it.each([["who may not write any more", () => { server.learn.members.get(mo)!.moderator = false; }, "You can’t write lessons any more. Copy what you want to keep."], ["whose account was turned off", () => { server.learn.members.get(mo)!.turnedOff = true; }, "You can’t publish this right now."]])("stays for a writer %s when the device can't keep its words, and offers nothing that can't be done", async (_, lose, why) => {
    keepNothing();
    const page = await write();
    await press(page, "Publish");
    await fill(page);
    lose();
    await comeBack();
    expect(fields(page, "Title")[0].value).toBe("Why cork matters");
    expect([...page.querySelectorAll("form [role=alert]")].map(({ textContent }) => textContent)).toEqual([why, "This device can’t keep what you typed. Copy it or throw it away, then leave."]);
    expect(button(page, "Publish")).toBeUndefined();
    await act(async () => { expect(requestWorkspaceNavigation("/pilot/home")).toBe(false); });
    expect([...page.querySelectorAll("form [role=alert]")].map(({ textContent }) => textContent)).toEqual([why, "This device can’t keep what you typed. Copy it or throw it away, then leave."]);
  });

  it("makes way for the age page once its writer is signed out, also when the device can't keep the words", async () => {
    keepNothing();
    const page = await write();
    await type(page, "Title", "Mine");
    server.signedIn = null;
    server.nextRead = [1, 2].map(() => Response.json({ code: "age_needed", message: "Confirm." }, { status: 403 }));
    await comeBack();
    expect(router.replace).toHaveBeenCalledWith(expect.stringContaining("/pilot/age?next="));
    await comeBack();
    expect(page.textContent).toContain("This device couldn’t keep what you typed, so that is gone.");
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
    expect(readable(page)).toContain("The lesson you are writing is still here.");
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
    expect(readable(page)).toContain("You can’t publish this right now.");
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
    const answer = holdReads("authoring"), again = await open();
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
    expect(document.activeElement).toBe(button(again, "Go on with your new lesson"));
  });

  it("tells a writer whose sign-in ended when this device could not keep the words", async () => {
    keepNothing();
    const page = await write();
    await type(page, "Title", "Mine");
    server.signedIn = null;
    await comeBack();
    expect(page.querySelector('[role="alert"]')?.textContent).toBe("You’re signed out. This device couldn’t keep what you typed, so that is gone.Sign in");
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
