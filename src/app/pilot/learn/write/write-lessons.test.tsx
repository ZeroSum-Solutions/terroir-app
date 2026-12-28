import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { cleanup, mount } from "@/test/render";

import { ana, button, comeBack, estate, focusedWords, gate, mo, pat, press, pretendLearn, publish, publishMany, readable, settle } from "../learn.test-helper";
import { LessonReader } from "../lesson/lesson-reader";
import { LessonList } from "../lesson-list";

const router = vi.hoisted(() => ({ replace: () => undefined }));
vi.mock("next/navigation", () => ({ useRouter: () => router }));

let server: ReturnType<typeof pretendLearn>;
beforeEach(() => { server = pretendLearn(mo); });
afterEach(async () => {
  await cleanup();
  window.dispatchEvent(new Event("terroir:session-changed"));
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

async function open(page: React.ReactElement = <LessonList />) {
  const shown = await mount(page);
  await settle();
  return shown;
}

describe("your lessons", () => {
  it("is offered only to people who may write", async () => {
    server.signedIn = ana;
    for (const lost of [[], ["authoring"]]) {
      server.lost = lost;
      expect((await open()).textContent).toBe("There are no lessons yet.Lessons you finishedOnly you can see these.");
      await cleanup();
    }
    server.signedIn = null;
    window.dispatchEvent(new Event("terroir:session-changed"));
    expect((await open()).textContent).not.toContain("Your lessons");
  });

  it("lists the lessons a person may change, and lets a hidden one only be removed", async () => {
    const hidden = await publish(server.learn, { title: "Hidden one" });
    const id = await publish(server.learn);
    server.learn.hidden.add(hidden);
    const page = await open();
    expect(readable(page)).not.toContain("A moderator hid");
    await press(page, "Your lessons");
    const list = page.querySelector("ul")!, focused = focusedWords();
    expect(list.querySelector("a")?.getAttribute("href")).toBe(`/pilot/learn/lesson?id=${id}`);
    expect(list.textContent).not.toContain("Hidden one");
    expect(list.textContent).toContain("A moderator hid this lesson or its page.");
    await press(page, "Remove this lesson");
    expect(server.sent).toEqual([]);
    await press(page, "Remove for good");
    expect(server.sent[0].command).toEqual({ kind: "remove", lessonId: hidden });
    expect(focused.at(-1)).toBe("The lesson is removed.");
    expect(list.querySelectorAll("li")).toHaveLength(1);
  });

  it.each([["at once", "The lesson is removed.", false], ["by a newer read after an answer that was lost", "That lesson isn’t in your list any more.", true]])("says %s that a hidden page's last lesson is gone, which leaves nothing else to show", async (_, words, lost) => {
    await publish(server.learn, {}, { kind: "producer", pageId: estate });
    server.learn.producers.get(estate)!.hidden = true;
    server.signedIn = pat;
    const page = await open();
    await press(page, "Your lessons");
    await press(page, "Remove this lesson");
    server.loseNext = lost;
    await press(page, "Remove for good");
    if (lost) await comeBack();
    expect(document.activeElement?.textContent).toBe(words);
    expect(page.textContent).not.toContain("we don’t know");
  });

  it("doesn't say that a lesson is removed when that was refused", async () => {
    await publish(server.learn, {}, { kind: "producer", pageId: estate });
    server.learn.producers.get(estate)!.hidden = true;
    server.signedIn = pat;
    const page = await open();
    await press(page, "Your lessons");
    const remove = button(page, "Remove this lesson");
    expect(document.getElementById(remove.getAttribute("aria-describedby")!)?.textContent).toContain("By Example Estate, version 1");
    await press(page, "Remove this lesson");
    delete server.learn.producers.get(estate)!.team[pat];
    await press(page, "Remove for good");
    expect(page.querySelector("[role=alert]")?.textContent).toContain("Nothing was saved.");
    await comeBack();
    expect(page.textContent).not.toMatch(/removed|any more/);
  });

  it("says no longer that one is removed once the next removal is refused", async () => {
    for (const title of ["First", "Second"]) server.learn.hidden.add(await publish(server.learn, { title }));
    const page = await open();
    await press(page, "Your lessons");
    await press(page, "Remove this lesson");
    await press(page, "Remove for good");
    expect(page.textContent).toContain("The lesson is removed.");
    server.learn.members.get(mo)!.suspended = true;
    await press(page, "Remove this lesson");
    await press(page, "Remove for good");
    expect(page.querySelector("[role=alert]")?.textContent).toContain("Your account is suspended");
    expect(page.textContent).not.toContain("The lesson is removed.");
  });

  it("says once why it can't be read", async () => {
    await publish(server.learn);
    const page = await open(), alerts = () => [...page.querySelectorAll("[role=alert]")].map(({ textContent }) => textContent);
    for (const lost of [["lessons", "authoring"], ["authoring"]]) {
      server.lost = lost;
      await comeBack();
      expect(alerts()).toEqual(["We couldn’t load this. Check the connection, then try again."]);
      server.lost = [];
      await press(page, "Try again");
      expect(alerts()).toEqual([]);
      expect(button(page, "Your lessons").closest("[inert]")).toBeNull();
    }
    // They go on in the section, which was closed.
    expect(document.activeElement).toBe(page.querySelector("ul a"));
    await press(page, "Your lessons");
    server.lost = ["authoring"];
    await comeBack();
    // Also when it is read again by itself while they are at the button.
    button(page, "Try again").focus();
    server.lost = [];
    await comeBack();
    expect(document.activeElement).toBe(page.querySelector("ul a"));
  });

  it("still says that a lesson may be removed while nothing can be read", async () => {
    server.learn.hidden.add(await publish(server.learn));
    const page = await open();
    await press(page, "Your lessons");
    await press(page, "Remove this lesson");
    server.turnAway = new Response(null, { status: 500 });
    await press(page, "Remove for good");
    server.lost = ["lessons", "authoring"];
    await comeBack();
    expect(readable(page)).toContain("We don’t know yet if the lesson was removed.");
    expect(readable(page)).not.toContain("What you typed");
    server.lost = [];
    const answer = gate(), { fetch } = globalThis;
    vi.stubGlobal("fetch", async (address: string, init?: RequestInit) => { await answer.shut; return fetch(address, init); });
    await comeBack();
    // Not for the moment that a check takes.
    expect(readable(page)).not.toContain("know yet");
    await answer.open();
    // A refusal says nothing about the time before.
    server.learn.members.get(mo)!.suspended = true;
    await press(page, "Remove for good");
    server.lost = ["lessons", "authoring"];
    await comeBack();
    expect(readable(page)).toContain("We don’t know yet if the lesson was removed.");
    server.learn.members.get(mo)!.suspended = false;
    server.lost = [];
    await comeBack();
    await press(page, "Remove for good");
    server.lost = ["lessons", "authoring"];
    await comeBack();
    expect(readable(page)).not.toContain("know yet");
  });

  it("doesn't say that a lesson has left the list when it only slid off the first fifty", async () => {
    const ids = await publishMany(server.learn, 51);
    server.learn.hidden.add(ids[1]);
    const page = await open();
    await press(page, "Your lessons");
    await press(page, "Remove this lesson");
    server.turnAway = new Response(null, { status: 500 });
    await press(page, "Remove for good");
    await publish(server.learn);
    await comeBack();
    expect(page.querySelector("ul")?.textContent).not.toContain("A moderator hid");
    expect(page.textContent).not.toContain("any more");
  });

  it("shows earlier ones after the first fifty", async () => {
    await publishMany(server.learn, 51);
    const page = await open();
    await press(page, "Your lessons");
    await press(page, "Show earlier ones");
    expect(page.querySelectorAll("ul")[0].children).toHaveLength(51);
    expect(document.activeElement?.textContent).toBe("Lesson 1");
  });

  it("marks a producer's lesson in the writer's own list too", async () => {
    await publish(server.learn, {}, { kind: "producer", pageId: estate });
    server.signedIn = pat;
    const page = await open();
    await press(page, "Your lessons");
    expect(page.querySelector("ul")?.textContent).toContain("From a producer By Example Estate, version 1");
  });
});

describe("taking a lesson away", () => {
  it.each([500, 401])("still says under the lesson that it may be removed while nothing can be read, after a %i", async (status) => {
    const page = await open(<LessonReader id={await publish(server.learn)} />);
    await press(page, "Remove this lesson");
    for (const refused of [false, true]) {
      if (refused) server.learn.members.get(mo)!.suspended = true;
      else server.turnAway = new Response(null, { status });
      await press(page, "Remove for good");
      server.lost = ["lesson"];
      await comeBack();
      expect(readable(page)).toContain("We don’t know yet if the lesson was removed.");
      server.lost = [];
      await comeBack();
    }
    server.learn.members.get(mo)!.suspended = false;
    await press(page, "Remove for good");
    expect(readable(page)).toBe("All lessonsLessonThe lesson is removed.");
    // And there is a way on when that page can't be read again.
    server.lost = ["lesson"];
    await comeBack();
    expect(readable(page)).toBe("All lessonsLessonWe couldn’t load this. Check the connection, then try again.Try again");
  });

  it("is offered only to the people who may change that lesson", async () => {
    const id = await publish(server.learn);
    server.signedIn = pat;
    expect(button(await open(<LessonReader id={id} />), "Remove this lesson")).toBeUndefined();
  });

  it("removes it only after asking once more", async () => {
    const id = await publish(server.learn);
    const page = await open(<LessonReader id={id} />), answer = gate(), question = "Remove this lesson for everyone? Its words are deleted for good. You can’t undo this.";
    await press(page, "Remove this lesson");
    expect(document.activeElement).toBe(button(page, "Keep it"));
    for (const name of ["aria-describedby", "aria-labelledby"]) expect(document.getElementById(document.activeElement!.closest(`[${name}]`)!.getAttribute(name)!)?.textContent).toBe(question);
    server.learn.members.get(mo)!.suspended = true;
    server.hold = answer.shut;
    await press(page, "Remove for good");
    expect([button(page, "Keep it"), button(page, "Remove for good")].map(({ disabled }) => disabled)).toEqual([true, true]);
    await answer.open();
    expect(page.querySelector("[role=alert]")?.textContent).toContain("Your account is suspended");
    expect(page.querySelector("h1")?.textContent).toBe("Why old vines matter");
    server.learn.members.get(mo)!.suspended = false;
    await press(page, "Keep it");
    expect(document.activeElement?.textContent).toBe("Remove this lesson");
    // Something else was said here before.
    await press(page, "Change it");
    await press(page, "Close");
    await press(page, "Remove this lesson");
    await press(page, "Remove for good");
    expect(document.activeElement?.textContent).toBe("The lesson is removed.");
    expect(page.textContent).toBe("All lessonsLessonThe lesson is removed.");
    expect(await server.learn.as(null).read({ view: "lesson", id })).toEqual({ ok: false, refusal: "LEARN_NOT_FOUND" });
    await comeBack();
    expect(page.textContent).toBe("All lessonsLessonWe can't find that lesson. It may have been removed.See all lessons");
    // The next person is not told what the last one did.
    server.signedIn = ana;
    await comeBack();
    await settle();
    expect(page.textContent).not.toContain("The lesson is removed.");
  });
});
