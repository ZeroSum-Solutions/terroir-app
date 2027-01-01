import { act } from "react";
import { describe, expect, it, vi } from "vitest";

import { mount } from "@/test/render";

import {
  alertText, ana, bo, buttons, comeBack, eachTest, focused, goTo, holdBack, isRead, link, loseAccount, member, noAnswer, press, router, said, section, settle, signIn, uuid,
} from "../clubs-test-helpers";
import { ClubScreen } from "./club-screen";

vi.mock("next/navigation", async () => (await import("../clubs-test-helpers")).navigation);
const here = eachTest();

async function open(clubId: string) {
  goTo(`/pilot/clubs/club?id=${clubId}`);
  const page = await mount(<ClubScreen />);
  await settle();
  return page;
}
const title = () => document.querySelector("h1")?.textContent;
/** For somebody signed in, and all of it is the same for a club that they can't see and for one that never was. */
const NO_CLUB = "We can't find that club. It may be private, closed or taken down.";
const WAYS_ON = "All clubsIf you’re a member of Terroir and somebody else ended your place or your invite here in the last 30 days, you can still report this club.Report";

describe("what the page shows", () => {
  it("shows a club and who runs it", async () => {
    const page = await open(await here.server.start("public"));
    expect(title()).toBe("Tuesday Tasters");
    expect(page.textContent).toContain("Porto · Open to everyone · 1 member");
    expect(page.textContent).toContain("One region a month.\n\nBring a glass.");
    expect(link("Ana")?.getAttribute("href")).toBe(`/pilot/people?id=${member(ana)}`);
    expect(buttons()).toEqual(["Report"]);
  });

  it("shows the club's photos with their words", async () => {
    const { server } = here, mediaId = uuid(70);
    server.clubs.photos.set(mediaId, { accountId: ana, width: 800, height: 600 });
    await open(await server.run(ana, { kind: "start_club", name: "Porto Pours", about: null, area: null, access: "public", photos: { photos: [{ mediaId, description: "A long table" }], shown: [] } }));
    expect(document.querySelector("img")?.getAttribute("alt")).toBe("A long table");
  });

  it("names nobody whose name can't be shown", async () => {
    const clubId = await here.server.start("public");
    here.server.clubs.members.get(member(ana))!.consent = "withdrawn";
    const page = await open(clubId);
    expect([section("Who runs it")?.textContent, page.textContent?.includes("Ana")]).toEqual(["Who runs itName hidden", false]);
  });

  it("shows a visitor no person and no report", async () => {
    here.server.signedIn = null;
    const page = await open(await here.server.start("request"));
    expect([title(), buttons()]).toEqual(["Tuesday Tasters", []]);
    expect(page.textContent).not.toContain("Ana");
  });

  it.each([["a private club", () => here.server.start("private")], ["a club that never was", async () => uuid(999)]])("says the same of %s", async (_which, club) => {
    const page = await open(await club());
    expect([page.textContent, said()]).toEqual([`Club${NO_CLUB}${WAYS_ON}`, NO_CLUB]);
    expect(link("All clubs")?.getAttribute("href")).toBe("/pilot/clubs");
  });

  it.each([["a private club", () => here.server.start("private")], ["a club that never was", async () => uuid(999)]])("tells a visitor to sign in, who may be in it, the same for %s", async (_which, club) => {
    here.server.signedIn = null;
    const clubId = await club(), page = await open(clubId);
    expect([page.textContent, buttons()]).toEqual([`Club${NO_CLUB}If you’re in this club or invited to it, sign in to see it.Sign inAll clubs`, []]);
    expect(link("Sign in")?.getAttribute("href")).toBe(`/login?next=${encodeURIComponent(`/pilot/clubs/club?id=${clubId}`)}`);
  });

  it("reads nothing for an address without a club", async () => {
    const page = await open("nonsense");
    expect([page.textContent, here.server.reads]).toEqual(["ClubThis link doesn’t lead to a club.All clubs", []]);
  });

  it("sends a visitor who hasn't confirmed their age to the age page", async () => {
    here.server.signedIn = null;
    here.server.nextRead = [Response.json({ code: "age_needed", message: "Confirm that you are 21 or older to see this." }, { status: 403 })];
    await open(await here.server.start("public"));
    expect(router.replace).toHaveBeenCalledExactlyOnceWith(expect.stringMatching(/^\/pilot\/age\?next=/));
  });

  it("says so once while this part is not built, and offers no useless retry", async () => {
    here.server.nextRead = [Response.json({ code: "not_ready", message: "x" }, { status: 503 })];
    const page = await open(await here.server.start("public"));
    expect([page.textContent, buttons()]).toEqual(["ClubThis part of Terroir is not ready yet.", []]);
  });

  it("loads again after no answer, and a keyboard goes on at the title", async () => {
    here.server.nextRead = [noAnswer()];
    const page = await mount(<main />), clubId = await here.server.start("public");
    page.querySelector("main")!.append(await open(clubId));
    expect(alertText()).toBe("We couldn’t load this. Check the connection, then try again.");
    await press("Try again");
    expect([title(), focused()]).toEqual(["Tuesday Tasters", "Tuesday Tasters"]);
  });

  it("has the title for a keyboard once it is known who is signed in", async () => {
    const page = await mount(<main />), clubId = await here.server.start("public"), found = loseAccount();
    page.querySelector("main")!.append(await open(clubId));
    expect([title(), buttons()]).toEqual([undefined, ["Try again"]]);
    found();
    await press("Try again");
    expect([title(), focused()]).toEqual(["Tuesday Tasters", "Tuesday Tasters"]);
  });

  it("moves nobody to the title at the next sign-in who tried again before", async () => {
    here.server.signedIn = null;
    goTo(`/pilot/clubs/club?id=${await here.server.start("public")}`);
    await mount(<main><ClubScreen /></main>);
    await settle();
    const found = loseAccount();
    await comeBack();
    found();
    await press("Try again");
    await act(async () => (document.activeElement as HTMLElement).blur());
    await comeBack();
    await signIn(here.server, bo);
    expect([title(), focused()]).toEqual(["Tuesday Tasters", null]);
  });

  it("moves nobody to the title who didn't ask, or who went on to something else", async () => {
    goTo(`/pilot/clubs/club?id=${await here.server.start("public")}`);
    const page = await mount(<main><input /><ClubScreen /></main>);
    await settle();
    expect([title(), focused()]).toEqual(["Tuesday Tasters", null]);
    await signIn(here.server, null);
    const found = loseAccount();
    await signIn(here.server, bo);
    found();
    const release = holdBack((url) => url === "/api/pilot/account");
    await press("Try again");
    page.querySelector("input")!.focus();
    await release();
    expect([title(), document.activeElement === page.querySelector("input")]).toEqual(["Tuesday Tasters", true]);
  });

  it("keeps a report that somebody writes about a club that they can't see, while the club is asked for again", async () => {
    await open(uuid(999));
    await press("Report");
    const note = document.querySelector("textarea");
    expect(note).not.toBeNull();
    const release = holdBack(isRead("club"));
    await comeBack();
    expect([document.querySelector("textarea") === note, said()]).toEqual([true, "Loading…"]);
    await release();
    here.server.nextRead = [noAnswer()];
    await comeBack();
    expect([document.querySelector("textarea") === note, alertText()?.startsWith("We couldn’t load this.")]).toEqual([true, true]);
  });

  it("shows nothing any more of a club that couldn't be found once it can", async () => {
    const clubId = await here.server.start("private"), page = await open(clubId);
    expect(link("All clubs")).not.toBeNull();
    await here.server.run(ana, { kind: "admit_person", clubId, memberId: member(bo), from: "none" });
    await comeBack();
    expect([title(), link("All clubs"), page.textContent?.includes("ended your place")]).toEqual(["Tuesday Tasters", null, false]);
  });

  it("stays, with the reason above it, when a return to the tab gets no answer", async () => {
    await open(await here.server.start("public"));
    here.server.nextRead = [noAnswer()];
    await comeBack();
    expect([title(), alertText()?.startsWith("We couldn’t load this.")]).toEqual(["Tuesday Tasters", true]);
  });
});
