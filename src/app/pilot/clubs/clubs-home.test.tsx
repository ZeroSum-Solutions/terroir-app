import { act } from "react";
import { describe, expect, it, vi } from "vitest";

import { cleanup, mount } from "@/test/render";

import { ClubsHome } from "./clubs-home";
import {
  alertText, ana, bo, button, buttons, comeBack, cy, eachTest, focused, goTo, holdBack, isRead, link, noAnswer, press, router, said, section, settle, signIn, stopClock, uuid,
} from "./clubs-test-helpers";

vi.mock("next/navigation", async () => (await import("./clubs-test-helpers")).navigation);
const here = eachTest();

async function open(address = "/pilot/clubs") {
  goTo(address);
  const page = await mount(<ClubsHome />);
  await settle();
  return page;
}
const rows = (title: string) => [...section(title)?.querySelectorAll("li") ?? []].map((row) => row.textContent);
const field = () => document.querySelector("input")!;
async function search(text: string) {
  await act(async () => { field().value = text; button("Search").click(); });
  await settle();
}
const many = async (last: number, each?: (clubId: string) => Promise<unknown>) => {
  for (let n = 1; n <= last; n += 1) {
    here.server.time.now += 3_600_001;
    const clubId = await here.server.start("public", `Club ${n}`);
    await each?.(clubId);
  }
};

describe("the clubs that anyone can find", () => {
  it("are the ones that aren't private, newest first, with a link to each", async () => {
    const { server } = here;
    server.signedIn = null;
    const first = await server.start("public", "Porto Pours");
    await server.start("private", "Secret Sippers");
    await server.start("request", "Garage Reds", null);
    await open();
    expect(rows("Find a club")).toEqual(["Garage RedsAsk to join · 1 member", "Porto PoursPorto · Open to everyone · 1 member"]);
    expect(link("Porto Pours")?.getAttribute("href")).toBe(`/pilot/clubs/club?id=${first}`);
    expect([server.reads, said()]).toEqual([["clubs"], ""]);
    // Above them, so that it doesn't move as they come.
    expect(link("Start a club")!.compareDocumentPosition(section("Find a club")!)).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
  });

  it("are found by name or area, and the count is said", async () => {
    await here.server.start("public", "Porto Pours", "Lisbon");
    await here.server.start("public", "Garage Reds", "Porto");
    await open();
    await search("lisb");
    expect([rows("Find a club"), said()]).toEqual([["Porto PoursLisbon · Open to everyone · 1 member"], "1 club found for “lisb”."]);
    await search(" porto ");
    expect([rows("Find a club").length, said()]).toEqual([2, "2 clubs found for “porto”."]);
    await search("nowhere");
    expect(said()).toBe("We found no club with “nowhere” in its name, town or region. Private clubs don’t show here.");
    await search("");
    expect([rows("Find a club").length, said(), window.location.search]).toEqual([2, "", ""]);
  });

  it("are the same after the way back from a club", async () => {
    await here.server.start("public", "Porto Pours", "Lisbon");
    await here.server.start("public", "Garage Reds", "Madrid");
    await open();
    await search("Lisbon & more");
    expect(window.location.pathname + window.location.search).toBe("/pilot/clubs?text=Lisbon+%26+more");
    await cleanup();
    await open("/pilot/clubs?text=lisbon");
    expect([rows("Find a club").length, field().value]).toEqual([1, "lisbon"]);
  });

  it("show the picture of a club that has one", async () => {
    const clubId = await here.server.start("public"), photo = { mediaId: uuid(801), description: "A table" };
    here.server.clubs.photos.set(photo.mediaId, { accountId: ana, width: 40, height: 30 });
    await here.server.run(ana, { kind: "save_club", clubId, expectedVersion: 1, name: "Tuesday Tasters", about: null, area: null, access: "public", photos: { photos: [photo], shown: [] } });
    await open();
    expect([section("Find a club")?.querySelector("li img")?.getAttribute("src")?.includes(photo.mediaId), section("Find a club")?.querySelector("li img")?.getAttribute("alt")]).toEqual([true, ""]);
  });

  it("aren't searched for the next person with the words of the one before", async () => {
    await open("/pilot/clubs?text=porto");
    await comeBack();
    expect([field().value, window.location.search]).toEqual(["porto", "?text=porto"]);
    // Their sign-in ends by itself.
    here.server.signedIn = null;
    await comeBack();
    expect([field().value, window.location.search, link("Sign in")?.getAttribute("href")]).toEqual(["", "", `/login?next=${encodeURIComponent("/pilot/clubs")}`]);
    await cleanup();
    here.server.signedIn = bo;
    await open("/pilot/clubs?text=porto");
    await signIn(here.server, cy);
    expect([field().value, window.location.search]).toEqual(["", ""]);
  });

  it("take the first tap after a return to the tab that moved nothing", async () => {
    const tapAfter = stopClock();
    await many(51);
    await open();
    await tapAfter(5000, document.querySelector("h2")!);
    await comeBack();
    await tapAfter(100, button("Show more clubs"));
    expect(rows("Find a club")).toHaveLength(51);
  });

  it("don't take a tap for a club that a return to the tab has just put there", async () => {
    const tapAfter = stopClock();
    await here.server.start("public", "Porto Pours");
    await open();
    await tapAfter(5000, field());
    here.server.time.now += 3_600_001;
    await here.server.start("public", "Garage Reds");
    await comeBack();
    const opened = vi.fn((event: Event) => event.preventDefault());
    link("Garage Reds")!.addEventListener("click", opened);
    await tapAfter(200, link("Garage Reds")!);
    expect(opened).not.toHaveBeenCalled();
  });

  it("follow the address, and so does the field", async () => {
    await here.server.start("public", "Porto Pours", "Lisbon");
    await here.server.start("public", "Garage Reds", "Madrid");
    await open("/pilot/clubs?text=lisbon");
    await search("x");
    await act(async () => goTo("/pilot/clubs?text=madrid"));
    await settle();
    expect([rows("Find a club"), field().value, alertText()]).toEqual([["Garage RedsMadrid · Open to everyone · 1 member"], "madrid", null]);
    await act(async () => goTo("/pilot/clubs"));
    await settle();
    expect([rows("Find a club").length, field().value]).toEqual([2, ""]);
    // What was wrong the first time doesn't come back with the search.
    await act(async () => goTo("/pilot/clubs?text=lisbon"));
    await settle();
    expect([field().value, field().getAttribute("aria-invalid"), alertText()]).toEqual(["lisbon", null, null]);
  });

  it("don't take a tap that was meant for what stood there before they came", async () => {
    const tapAfter = stopClock();
    await here.server.start("public", "Porto Pours");
    const release = holdBack(isRead("clubs"));
    await open();
    await tapAfter(5000, field());
    await release();
    const opened = vi.fn((event: Event) => event.preventDefault());
    link("Porto Pours")!.addEventListener("click", opened);
    await tapAfter(200, link("Porto Pours")!);
    expect(opened).not.toHaveBeenCalled();
    await tapAfter(1000, link("Porto Pours")!);
    expect(opened).toHaveBeenCalledOnce();
  });

  it("leave what somebody is typing alone while they are read again", async () => {
    await here.server.start("public");
    await open();
    field().value = "por";
    await comeBack();
    expect(field().value).toBe("por");
  });

  it("can be none at all", async () => {
    await open();
    expect(said()).toBe("There are no clubs to find yet.");
  });

  it("stay as they are while a search can't be made, and the field says why", async () => {
    await here.server.start("public");
    await open();
    for (const [text, why] of [["x", "Type at least 2 letters."], ["por\u202eto", "We can’t search for that. Use plain words."]]) {
      await search(text);
      expect([alertText(), document.activeElement === field(), field().getAttribute("aria-invalid"), rows("Find a club").length]).toEqual([why, true, "true", 1]);
    }
    await search("porto");
    expect([alertText(), field().getAttribute("aria-invalid")]).toEqual([null, null]);
  });

  it("can be looked for again after no answer, with the same words too", async () => {
    await here.server.start("public");
    await open();
    here.server.nextRead = [noAnswer(), noAnswer()];
    await search("porto");
    expect([alertText()?.startsWith("We couldn’t load this."), said()]).toEqual([true, ""]);
    await search("porto");
    expect(alertText()).not.toBeNull();
    await press("Try again");
    expect([alertText(), rows("Find a club").length, focused()]).toEqual([null, 1, "Find a club"]);
  });

  it("come fifty at a time, and a keyboard goes on at the first new one", async () => {
    await many(52);
    await open();
    expect(rows("Find a club")).toHaveLength(50);
    await press("Show more clubs");
    expect([rows("Find a club").length, focused()?.startsWith("Club 2Porto"), buttons()]).toEqual([52, true, ["Search"]]);
    await search("porto");
    expect([rows("Find a club").length, said()]).toEqual([50, "More than 50 clubs found for “porto”."]);
  });

  it("don't take the keyboard from somebody who went back to the search", async () => {
    await many(51);
    await open();
    const release = holdBack(isRead("clubs"));
    await press("Show more clubs");
    expect(button("Show more clubs").getAttribute("aria-busy")).toBe("true");
    field().focus();
    await release();
    expect([rows("Find a club").length, document.activeElement === field()]).toEqual([51, true]);
  });

  it("say under them that the next ones didn't come", async () => {
    await many(51);
    await open();
    here.server.nextRead = [noAnswer()];
    await press("Show more clubs");
    expect([rows("Find a club").length, focused(), buttons()]).toEqual([50, "We couldn’t load this. Check the connection, then try again.", ["Search", "Try again"]]);
    expect(section("Find a club")!.querySelector("ul")!.compareDocumentPosition(document.activeElement!)).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
    await press("Try again");
    expect([rows("Find a club").length, focused()?.startsWith("Club 1Porto")]).toEqual([51, true]);
  });

  it("ask for an answer to the age question first", async () => {
    here.server.signedIn = null;
    here.server.nextRead = [Response.json({ code: "age_needed", message: "Confirm that you are 21 or older to see this." }, { status: 403 })];
    await open("/pilot/clubs?text=porto");
    expect(router.replace).toHaveBeenCalledExactlyOnceWith(`/pilot/age?next=${encodeURIComponent("/pilot/clubs?text=porto")}`);
  });

  it("stay for a visitor while a return to the tab asks who is there", async () => {
    here.server.signedIn = null;
    await here.server.start("public");
    await open();
    const coming = comeBack();
    expect(rows("Find a club")).toHaveLength(1);
    await coming;
    expect(here.server.reads).toEqual(["clubs", "clubs"]);
  });

  it("say once that this part is not built", async () => {
    here.server.nextRead = [Response.json({ code: "not_ready", message: "x" }, { status: 503 })];
    expect((await open()).textContent).toBe("This part of Terroir is not ready yet.");
  });
});
