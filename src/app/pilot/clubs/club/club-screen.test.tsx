import { act } from "react";
import { describe, expect, it, vi } from "vitest";

import { mount } from "@/test/render";

import {
  alertText, ana, bo, button, buttons, comeBack, cy, eachTest, focused, goTo, holdBack, isCommand, isRead, link, loseAccount, member, noAnswer, press, refusal, router, said, section,
  settle, signIn, stopClock, uuid,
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
const kinds = () => here.server.sent.map(({ command }) => command.kind);
const place = () => document.querySelector('[aria-label="Your place in this club"]')?.textContent ?? null;
/** Bo is in this club, by an invite. */
async function boIsIn(access: "public" | "request" | "private") {
  const clubId = await here.server.start(access);
  await here.server.run(ana, { kind: "admit_person", clubId, memberId: member(bo), from: "none" });
  await here.server.run(bo, { kind: "join_club", clubId });
  return clubId;
}

describe("what the page shows", () => {
  it("shows a club, who runs it and a way in", async () => {
    const page = await open(await here.server.start("public"));
    expect(title()).toBe("Tuesday Tasters");
    expect(page.textContent).toContain("Porto · Open to everyone · 1 member");
    expect(page.textContent).toContain("One region a month.\n\nBring a glass.");
    expect(link("Ana")?.getAttribute("href")).toBe(`/pilot/people?id=${member(ana)}`);
    expect(buttons()).toEqual(["Join this club", "Report"]);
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

  it("shows a visitor no person, no report and the way to sign in, which comes back here", async () => {
    here.server.signedIn = null;
    const clubId = await here.server.start("request"), page = await open(clubId);
    expect([title(), buttons()]).toEqual(["Tuesday Tasters", []]);
    expect(page.textContent).not.toContain("Ana");
    expect(link("Sign in")?.getAttribute("href")).toBe(`/login?next=${encodeURIComponent(`/pilot/clubs/club?id=${clubId}`)}`);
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

  it.each([["people", "Members"], ["edit", "Change the club"]])("keeps the keyboard on the page when Try again brings another part of it: %s", async (show, name) => {
    here.server.signedIn = ana;
    const found = loseAccount();
    goTo(`/pilot/clubs/club?id=${await here.server.start("public")}&show=${show}`);
    await mount(<main><ClubScreen /></main>);
    await settle();
    found();
    await press("Try again");
    expect([title(), focused()?.startsWith(name)]).toEqual([name, true]);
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

describe("getting in and out", () => {
  it("joins at once, says so where the button was, and asks before leaving", async () => {
    const page = await open(await here.server.start("public"));
    await press("Join this club");
    expect([said(), focused()]).toEqual(["You’re in.", "You’re in."]);
    expect(page.textContent).toContain("2 members");
    expect(link("Members")?.getAttribute("href")).toContain("&show=people");
    await press("Leave the club");
    expect([kinds(), said(), focused()]).toEqual([["join_club"], "", "Leave the club? The club is open to everyone right now, but that can change. You won’t find what was written in the club’s chat any more, even if you come back. What you wrote there stays. If a message there should be reported or deleted, do that first."]);
    await press("Stay");
    expect(document.activeElement).toBe(button("Leave the club"));
    await press("Leave the club");
    await press("Leave");
    expect([said(), buttons()]).toEqual(["You left the club.", ["Join this club", "Report"]]);
  });

  it("leads those who are in the club to its room, also once it is closed, and nobody else", async () => {
    const { server } = here, clubId = await server.start("request"), room = () => link("Open the club’s chat")?.getAttribute("href") ?? null, its = `/pilot/inbox/chat?club=${clubId}`;
    await open(clubId);
    expect(room()).toBeNull();
    await press("Ask to join");
    expect([place(), room()]).toEqual([expect.stringMatching(/^You asked to join/), null]);
    await server.run(ana, { kind: "admit_person", clubId, memberId: member(bo), from: "asked" });
    await server.run(ana, { kind: "admit_person", clubId, memberId: member(cy), from: "none" });
    await comeBack();
    expect([place(), room()]).toEqual([expect.stringMatching(/^You’re a member/), its]);
    await signIn(server, cy);
    expect([place(), room()]).toEqual([expect.stringMatching(/^You’re invited/), null]);
    await signIn(server, ana);
    expect([place(), room()]).toEqual([expect.stringMatching(/^You run this club/), its]);
    await signIn(server, null);
    expect(room()).toBeNull();
    await server.run(ana, { kind: "close_club", clubId });
    await signIn(server, bo);
    expect([place(), room()]).toEqual([expect.stringMatching(/^You’re a member/), its]);
  });

  it("says who decides, asks where an organiser says yes, and takes the request back", async () => {
    const page = await open(await here.server.start("request"));
    expect(page.textContent).toContain("An organiser says yes or no.");
    await press("Ask to join");
    expect(said()).toBe("You asked to join. We’ll tell you when an organiser lets you in.");
    here.server.next = [refusal("SAFETY_SLOW_DOWN")];
    await press("Take back your request");
    expect([said(), alertText()?.includes("many times")]).toEqual(["", true]);
    await press("Take back your request");
    expect([said(), buttons()]).toEqual(["You took back your request.", ["Ask to join", "Report"]]);
  });

  it("says that they only asked when the club began to ask for a yes in the meantime", async () => {
    const { server } = here, clubId = await server.start("public");
    await open(clubId);
    await server.run(ana, { kind: "save_club", clubId, expectedVersion: 1, name: "Tuesday Tasters", about: null, area: null, access: "request" });
    await press("Join this club");
    expect([said(), place()]).toEqual(["You asked to join. We’ll tell you when an organiser lets you in.", "You asked to joinTake back your request"]);
  });

  it("keeps the words after somebody leaves a private club, which they can't open any more", async () => {
    const clubId = await here.server.start("private");
    await here.server.run(ana, { kind: "admit_person", clubId, memberId: member(bo), from: "none" });
    const page = await open(clubId);
    expect(buttons()).toEqual(["Accept the invite", "Say no", "Report"]);
    await press("Accept the invite");
    await press("Leave the club");
    expect(focused()).toBe("Leave the club? You won’t see it any more. To come back, you need a new invite. You won’t find what was written in the club’s chat any more, even if you come back. What you wrote there stays. If a message there should be reported or deleted, do that first.");
    await press("Leave");
    expect([page.textContent, focused()]).toEqual(["ClubYou left the club.All clubs", "You left the club."]);
    // By the next check the words may be untrue, so the reason takes their place.
    await comeBack();
    expect(page.textContent).toBe(`Club${NO_CLUB}${WAYS_ON}`);
  });

  it.each([
    ["public", "You may need a new invite to come in later."], ["request", "You may need a new invite to come in later."], ["private", "You won’t see it any more. To come back, you need a new invite."],
  ] as const)("asks before an invite to a club that is %s is turned down, with what changes nothing first", async (access, why) => {
    const clubId = await here.server.start(access);
    await here.server.run(ana, { kind: "admit_person", clubId, memberId: member(bo), from: "none" });
    const page = await open(clubId);
    await press("Say no");
    expect([focused(), buttons().slice(0, 2), kinds()]).toEqual([`Say no to the invite? ${why}`, ["Keep the invite", "Say no"], []]);
    await press("Say no");
    expect(page.textContent).toContain("You said no to the invite.");
  });

  it("brings the whole question into view, so that a small phone hides no answer", async () => {
    await open(await boIsIn("public"));
    const seen: (string | null)[] = [];
    HTMLElement.prototype.scrollIntoView = function scrollIntoView(this: HTMLElement) { seen.push(this.textContent); };
    const question = expect.stringMatching(/^Leave the club\?.*StayLeave$/);
    await press("Leave the club");
    expect(seen).toEqual([question]);
    // The notice about it stands above the question and shoves it down.
    here.server.next = [refusal("SAFETY_SLOW_DOWN")];
    await press("Leave");
    Reflect.deleteProperty(HTMLElement.prototype, "scrollIntoView");
    expect(seen.at(-1)).toEqual(question);
    expect(seen.length).toBeGreaterThan(1);
  });

  it("brings it into view again when the club couldn't be read, which is said above it", async () => {
    await open(await boIsIn("public"));
    const seen: (string | null)[] = [], real = fetch;
    HTMLElement.prototype.scrollIntoView = function scrollIntoView(this: HTMLElement) { seen.push(this.textContent); };
    vi.stubGlobal("fetch", async () => noAnswer());
    const release = holdBack(isRead("club"));
    await press("Leave the club");
    expect(seen).toHaveLength(1);
    await release();
    Reflect.deleteProperty(HTMLElement.prototype, "scrollIntoView");
    vi.stubGlobal("fetch", real);
    expect([alertText()?.startsWith("We couldn’t load this."), seen.length, seen[1]]).toEqual([true, 2, seen[0]]);
  });

  it("asks with the club as it is now", async () => {
    const { server } = here, clubId = await boIsIn("public");
    await open(clubId);
    await server.run(ana, { kind: "save_club", clubId, expectedVersion: 1, name: "Tuesday Tasters", about: null, area: null, access: "private" });
    await press("Leave the club");
    expect(document.querySelector("[data-question]")?.textContent).toBe("Leave the club? You won’t see it any more. To come back, you need a new invite. You won’t find what was written in the club’s chat any more, even if you come back. What you wrote there stays. If a message there should be reported or deleted, do that first.");
    // And no more when there is nothing left to leave.
    await server.run(ana, { kind: "remove_person", clubId, memberId: member(bo), from: "member" });
    await comeBack();
    expect(document.querySelector("[data-question]")).toBeNull();
  });

  it("closes a question that is out of date for good, and keeps the keyboard's place", async () => {
    const clubId = await here.server.start("public"), again = () => here.server.run(ana, { kind: "admit_person", clubId, memberId: member(bo), from: "none" });
    await again();
    await open(clubId);
    await press("Say no");
    await here.server.run(ana, { kind: "remove_person", clubId, memberId: member(bo), from: "invited" });
    await comeBack();
    expect([document.querySelector("[data-question]"), document.activeElement === document.querySelector('[aria-label="Your place in this club"]')]).toEqual([null, true]);
    await again();
    await comeBack();
    expect([document.querySelector("[data-question]"), buttons()]).toEqual([null, ["Accept the invite", "Say no", "Report"]]);
  });

  it("shows where the answer put them, and nothing to press, until the club is read again", async () => {
    const page = await open(await here.server.start("public")), release = holdBack(isRead("club"));
    await press("Join this club");
    expect([said(), place(), buttons()]).toEqual(["You’re in.", "You’re a member", ["Report"]]);
    await release();
    expect(place()).toBe("You’re a memberOpen the club’s chatMembersLeave the club");
    await press("Leave the club");
    here.server.nextRead = [noAnswer()];
    await press("Leave");
    expect([said(), place(), alertText()?.startsWith("We couldn’t load this."), page.textContent?.includes("2 members")]).toEqual(["You left the club.", "You’re not in this club", true, true]);
  });

  it.each([["comes", null], ["doesn't come", noAnswer]])("offers nothing of a read from before the answer, when the next one %s", async (_does, next) => {
    await open(await boIsIn("public"));
    const [readComes, answerComes] = [holdBack(isRead("club"), 1), holdBack(isCommand)];
    await press("Leave the club");
    await press("Leave");
    await readComes();
    if (next) here.server.nextRead = [next()];
    const thenRead = holdBack(isRead("club"));
    await answerComes();
    expect([said(), place(), buttons()]).toEqual(["You left the club.", "You’re not in this club", ["Report"]]);
    await thenRead();
    expect([said(), place()]).toEqual(["You left the club.", next ? "You’re not in this club" : "Join this club"]);
  });

  it("still says what was done to somebody who looked at another tab meanwhile", async () => {
    await open(await here.server.start("public"));
    const release = holdBack(isCommand);
    await press("Join this club");
    await comeBack();
    await release();
    // The card says already where they are, and it took the focus of the button that went.
    expect([said(), place(), focused()]).toEqual(["You’re in.", "You’re a memberOpen the club’s chatMembersLeave the club", place()]);
  });

  it("says no more what was done when the club says otherwise", async () => {
    const clubId = await here.server.start("public");
    await open(clubId);
    here.server.nextRead = [noAnswer()];
    await press("Join this club");
    expect(said()).toBe("You’re in.");
    await here.server.run(ana, { kind: "remove_person", clubId, memberId: member(bo), from: "member" });
    await press("Try again");
    expect([said(), place()]).toEqual(["", "You can’t join this club."]);
  });

  it("doesn't call somebody back who went on to something else", async () => {
    await open(await here.server.start("public"));
    const release = holdBack(isCommand);
    await press("Join this club");
    button("Report").focus();
    await release();
    expect([said(), focused()]).toEqual(["You’re in.", "Report"]);
  });

  it("doesn't repeat what was done once somebody comes back, because it may be untrue by then", async () => {
    const clubId = await here.server.start("public");
    await open(clubId);
    await press("Join this club");
    await here.server.run(ana, { kind: "remove_person", clubId, memberId: member(bo), from: "member" });
    await comeBack();
    expect([said(), place()]).toEqual(["", "You can’t join this club."]);
  });

  it("says nothing of one club on the page of another", async () => {
    const [first, second] = [await here.server.start("public", "Porto Pours"), await here.server.start("public", "Garage Reds")];
    await here.server.run(bo, { kind: "join_club", clubId: second });
    await open(first);
    await press("Join this club");
    await act(async () => goTo(`/pilot/clubs/club?id=${second}`));
    await settle();
    expect([title(), said(), buttons()]).toEqual(["Garage Reds", "", ["Leave the club", "Report"]]);
  });

  it("tells somebody who was removed only that they can't join", async () => {
    const clubId = await boIsIn("public");
    await here.server.run(ana, { kind: "remove_person", clubId, memberId: member(bo), from: "member" });
    const page = await open(clubId);
    expect(page.textContent).toContain("You can’t join this club.");
    expect(buttons()).toEqual(["Report"]);
  });

  it.each([["hasn't joined", { closed: true }], ["has an account that is turned off", { disabled: true }]])("sends somebody who %s to their profile", async (_who, change) => {
    const clubId = await here.server.start("public");
    Object.assign(here.server.clubs.members.get(member(bo))!, change);
    await open(clubId);
    expect([alertText(), link("Set up or check your profile")?.getAttribute("href"), link("Sign in"), place(), buttons()]).toEqual([null, "/pilot/people/join", null, null, ["Report"]]);
  });
});

describe("the offer to run a club", () => {
  const offered = async (access: "public" | "private" = "public") => {
    const clubId = await boIsIn(access);
    await here.server.run(ana, { kind: "set_role", clubId, memberId: member(bo), role: "organiser" });
    return { clubId, page: await open(clubId) };
  };

  it("says who will see it, and is taken with a yes", async () => {
    const { page } = await offered();
    expect(page.textContent).toContain("An organiser asks you to run this club with them. Every member of Terroir can see who runs a club.");
    await press("Run it too");
    expect([said(), link("Bo") !== null, buttons()]).toEqual(["You run this club now.", true, ["Leave the club", "Report"]]);
    expect([link("Members and requests") !== null, link("Change the club")?.getAttribute("href")?.endsWith("&show=edit"), page.textContent?.includes("You’re the only organiser")]).toEqual([true, true, false]);
    await press("Leave the club");
    expect(focused()).toBe("Leave the club? You won’t run it any more. The club is open to everyone right now, but that can change. You won’t find what was written in the club’s chat any more, even if you come back. What you wrote there stays. If a message there should be reported or deleted, do that first.");
  });

  it("can be answered once", async () => {
    await offered();
    const release = holdBack(isCommand);
    await act(async () => button("Run it too").click());
    expect(button("No, thanks").disabled).toBe(true);
    await release();
  });

  it("names fewer readers in a private club", async () => {
    expect((await offered("private")).page.textContent).toContain("Everyone who is in it or invited can see who runs it.");
  });

  it("is gone after a no", async () => {
    await offered();
    await press("No, thanks");
    expect([said(), buttons()]).toEqual(["You said no. You’re still a member.", ["Leave the club", "Report"]]);
  });

  it("goes with its buttons when it was taken back, and the reason stays", async () => {
    const { clubId } = await offered();
    await here.server.run(ana, { kind: "set_role", clubId, memberId: member(bo), role: "member" });
    await press("Run it too");
    expect([alertText(), buttons()]).toEqual(["You can't do that in this club. Nothing was saved.", ["Leave the club", "Report"]]);
  });

  it("lets nobody leave who became the only organiser in the meantime", async () => {
    here.server.signedIn = ana;
    const clubId = await boIsIn("public");
    for (const by of [ana, bo]) await here.server.run(by, { kind: "set_role", clubId, memberId: member(bo), role: "organiser" });
    await open(clubId);
    await here.server.run(bo, { kind: "leave_club", clubId });
    await press("Leave the club");
    expect([document.querySelector("[data-question]"), buttons()]).toEqual([null, ["Close the club", "Report"]]);
    // Nor does the question come back by itself once there is somebody to run it again.
    await here.server.run(bo, { kind: "join_club", clubId });
    for (const by of [ana, bo]) await here.server.run(by, { kind: "set_role", clubId, memberId: member(bo), role: "organiser" });
    await comeBack();
    expect([document.querySelector("[data-question]"), buttons()]).toEqual([null, ["Leave the club", "Close the club", "Report"]]);
  });

  it("lets the only organiser not leave, and says why", async () => {
    here.server.signedIn = ana;
    const page = await open(await here.server.start("public"));
    expect(page.textContent).toContain("You’re the only organiser. To leave, find somebody to run the club first, or close it.");
    expect(buttons()).toEqual(["Close the club", "Report"]);
  });

  it("lets the first organiser close the club after a question, and then leave it", async () => {
    here.server.signedIn = ana;
    const page = await open(await here.server.start("public"));
    await press("Close the club");
    expect([kinds(), focused()]).toEqual([[], "Close the club? Nobody can join, change the club or write in its chat any more, and it can’t be opened again. Its members can still read it."]);
    await press("Keep it open");
    expect(document.activeElement).toBe(button("Close the club"));
    await press("Close the club");
    const release = holdBack(isRead("club"));
    await press("Close it for good");
    expect(place()).toBe("You run this club");
    await release();
    expect([said(), page.textContent?.includes("Porto · Closed · 1 member"), place()]).toEqual(["The club is closed.", true, "You run this clubOpen the club’s chatMembersLeave the club"]);
    await press("Leave the club");
    expect(focused()).toBe("Leave the club? You won’t run it any more. This club is closed. If you leave, you can’t read it or its chat any more. What you wrote there stays. If a message there should be reported or deleted, do that first.");
  });
});

describe("when something goes wrong", () => {
  it("looks again after an answer that never came, and says so", async () => {
    here.server.next = ["saved but lost"];
    await open(await here.server.start("public"));
    const release = holdBack(isRead("club"));
    await press("Join this club");
    expect([alertText()?.includes("we don’t know if this was saved"), focused()]).toEqual([true, alertText()]);
    await release();
    expect([alertText(), place()]).toEqual(["We didn’t get a clear answer, so we looked again. This page shows how it is now.", `You’re a member${alertText()}Open the club’s chatMembersLeave the club`]);
  });

  it("says once that there is no connection, not in two places", async () => {
    await boIsIn("public").then(open);
    await press("Leave the club");
    const real = fetch;
    vi.stubGlobal("fetch", async () => noAnswer());
    await press("Leave");
    expect([document.querySelectorAll('[role="alert"]').length, alertText()?.includes("we don’t know if this was saved")]).toEqual([1, true]);
    vi.stubGlobal("fetch", real);
    await press("Leave");
    expect([said(), place()]).toEqual(["You left the club.", "Join this club"]);
  });

  it("says why the club can't be read, with the way on, beside a press that had no answer", async () => {
    await open(await here.server.start("public"));
    here.server.next = ["lost"];
    here.server.nextRead = [refusal("PEOPLE_AGE_NEEDED")];
    await press("Join this club");
    const alerts = [...document.querySelectorAll('[role="alert"]')].map((one) => one.textContent);
    expect([alerts, link("Open your profile") !== null]).toEqual([[expect.stringContaining("21 or older"), expect.stringContaining("we don’t know if this was saved")], true]);
  });

  it.each([["public", "Join this club", "Joining…"], ["request", "Ask to join", "Asking…"]] as const)("says what is on its way: %s", async (access, words, working) => {
    await open(await here.server.start(access));
    const release = holdBack(isCommand);
    await press(words);
    expect([button(working)?.disabled, button(words)]).toEqual([true, undefined]);
    await release();
  });

  it("reports the club, and nothing else", async () => {
    const clubId = await here.server.start("public"), told: string[] = [];
    await open(clubId);
    const real = fetch;
    vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
      if (url !== "/api/pilot/safety") return real(url, init);
      told.push(String(init?.body));
      return noAnswer();
    });
    await press("Report");
    await act(async () => document.querySelector<HTMLInputElement>('form input[type="radio"]')!.click());
    await press("Send report");
    expect(told.map((body) => JSON.parse(body).command)).toEqual([expect.objectContaining({ kind: "report", item: { kind: "club", id: clubId } })]);
  });

  it("doesn't let Stay hide that nobody knows if somebody left", async () => {
    const clubId = await boIsIn("public");
    await open(clubId);
    await press("Leave the club");
    here.server.next = ["lost"];
    here.server.nextRead = [noAnswer()];
    await press("Leave");
    await press("Stay");
    expect(place()).toContain("we don’t know if this was saved");
  });

  it("drops a refusal that was read when the question closes", async () => {
    await open(await boIsIn("public"));
    await press("Leave the club");
    here.server.next = [refusal("SAFETY_SLOW_DOWN")];
    await press("Leave");
    expect(alertText()).toContain("many times");
    await press("Stay");
    expect(alertText()).toBeNull();
  });

  it("keeps the reason when the club is gone after a press", async () => {
    const clubId = await here.server.start("private");
    await here.server.run(ana, { kind: "admit_person", clubId, memberId: member(bo), from: "none" });
    const page = await open(clubId);
    await here.server.run(ana, { kind: "remove_person", clubId, memberId: member(bo), from: "invited" });
    await press("Accept the invite");
    expect(page.textContent).toBe(`Club${NO_CLUB}${WAYS_ON}`);
  });

  it("says that it looked again when the club is gone after an answer that never came", async () => {
    const page = await open(await boIsIn("private"));
    await press("Leave the club");
    here.server.next = ["saved but lost"];
    await press("Leave");
    expect(page.textContent).toBe(`Club${NO_CLUB}We didn’t get a clear answer, so we looked again. This page shows how it is now.${WAYS_ON}`);
  });

  it("lets somebody whom an organiser put out of a private club report it", async () => {
    const clubId = await boIsIn("private");
    await open(clubId);
    await here.server.run(ana, { kind: "remove_person", clubId, memberId: member(bo), from: "member" });
    await comeBack();
    expect([said(), buttons()]).toEqual([NO_CLUB, ["Report"]]);
  });

  it("drops a refusal that may be untrue by now: after a return to the tab, and after a look at the members", async () => {
    const clubId = await here.server.start("public");
    await open(clubId);
    for (const way of [comeBack, async () => { for (const show of ["&show=people", ""]) { await act(async () => goTo(`/pilot/clubs/club?id=${clubId}${show}`)); await settle(); } }]) {
      here.server.next = [refusal("SAFETY_SLOW_DOWN")];
      await press("Join this club");
      expect(alertText()).toContain("many times");
      await way();
      expect([alertText(), title()]).toEqual([null, "Tuesday Tasters"]);
    }
  });

  it("says why there is no club right after somebody came in", async () => {
    const page = await open(await here.server.start("public"));
    here.server.nextRead = [refusal("CLUBS_NOT_FOUND")];
    await press("Join this club");
    expect(page.textContent).toContain("We can't find that club.");
  });

  it("says no more what was done before a press that was refused", async () => {
    await open(await here.server.start("public"));
    await press("Join this club");
    await press("Leave the club");
    here.server.next = [refusal("SAFETY_SLOW_DOWN")];
    await press("Leave");
    expect([said(), alertText()?.includes("many times")]).toEqual(["", true]);
  });

  it("shows the port's own words for a refusal, and the way to a profile that has to be renewed", async () => {
    const clubId = await here.server.start("public");
    here.server.clubs.members.get(member(bo))!.consent = "outdated";
    await open(clubId);
    await press("Join this club");
    expect([alertText(), link("Open your profile")?.getAttribute("href")]).toEqual(["Agree to the member terms first. Nothing was saved.", "/pilot/people/me"]);
  });

  it("sends one command for two presses, says that it is on its way, and stops the other buttons", async () => {
    await open(await boIsIn("public"));
    await press("Leave the club");
    const release = holdBack(isCommand);
    await act(async () => { button("Leave").click(); button("Leave").click(); });
    expect([...document.querySelectorAll("button")].map((one) => `${one.textContent}${one.disabled ? " off" : ""}`)).toEqual(["Stay off", "Saving… off", "Report"]);
    await release();
    expect(kinds()).toEqual(["leave_club"]);
  });

  it("doesn't take the second half of a double tap for an answer to its question", async () => {
    const tapAfter = stopClock();
    await open(await boIsIn("public"));
    await tapAfter(1000, button("Leave the club"));
    await tapAfter(200, button("Leave"));
    expect(kinds()).toEqual([]);
    await tapAfter(1000, button("Leave"));
    expect(kinds()).toEqual(["leave_club"]);
    // The way back in comes where the way out was.
    await tapAfter(200, button("Join this club"));
    expect(kinds()).toEqual(["leave_club"]);
  });

  it.each(["request", "invited"] as const)("doesn't take the second tap on Try again for a yes to what comes up in its place: %s", async (which) => {
    const tapAfter = stopClock(), clubId = await here.server.start("request");
    if (which === "invited") await here.server.run(ana, { kind: "admit_person", clubId, memberId: member(bo), from: "none" });
    await open(clubId);
    here.server.nextRead = [noAnswer()];
    await comeBack();
    await tapAfter(1000, button("Try again"));
    await tapAfter(200, button(which === "invited" ? "Accept the invite" : "Ask to join"));
    expect(kinds()).toEqual([]);
  });

  it("doesn't take a tap right after something moved the buttons: the club as it is now, or a refusal that came late", async () => {
    const tapAfter = stopClock(), clubId = await here.server.start("public");
    await open(clubId);
    await tapAfter(5000, document.querySelector("h1")!);
    await here.server.run(ana, { kind: "save_club", clubId, expectedVersion: 1, name: "Tuesday Tasters", about: null, area: null, access: "request" });
    await comeBack();
    await tapAfter(200, button("Ask to join"));
    expect(kinds()).toEqual([]);
    here.server.next = [refusal("SAFETY_SLOW_DOWN")];
    const release = holdBack(isCommand, 1), read = holdBack(isRead("club"));
    await tapAfter(1000, button("Ask to join"));
    await tapAfter(5000, document.querySelector("h1")!);
    await release();
    await tapAfter(200, button("Ask to join"));
    expect(kinds()).toEqual(["join_club"]);
    await read();
  });

  it("shows nothing of one person's club to somebody who took over the sign-in without a word of it here", async () => {
    const clubId = await here.server.start("private");
    await here.server.run(ana, { kind: "admit_person", clubId, memberId: member(bo), from: "none" });
    const page = await open(clubId), release = holdBack(isRead("club"));
    here.server.signedIn = cy;
    await comeBack();
    expect(page.textContent).not.toContain("Tuesday");
    await release();
    expect(page.textContent).toContain(NO_CLUB);
  });

  it("shows nothing of one person's club to the next one", async () => {
    const clubId = await here.server.start("private");
    await here.server.run(ana, { kind: "admit_person", clubId, memberId: member(bo), from: "none" });
    const page = await open(clubId), release = holdBack(isRead("club"));
    await signIn(here.server, cy);
    expect(page.textContent).not.toContain("Tuesday");
    await release();
    expect(page.textContent).toContain("We can't find that club.");
  });
});
