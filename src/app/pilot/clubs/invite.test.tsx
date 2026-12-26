import { act } from "react";
import { describe, expect, it, vi } from "vitest";

import { mount } from "@/test/render";

import { ClubScreen } from "./club/club-screen";
import {
  alertText, ana, bo, button, buttons, comeBack, cy, eachTest, focused, goTo, holdBack, isCommand, isRead, link, member, noAnswer, press, refusal, section, settle, stopClock, uuid,
} from "./clubs-test-helpers";
import { PersonPanel } from "./person-panel";

vi.mock("next/navigation", async () => (await import("./clubs-test-helpers")).navigation);
const here = eachTest(ana);
const place = async (who: string, clubId: string) => { const club = await here.server.clubs.as(who).read({ view: "club", clubId }); return club.ok ? club.value.me?.place : club.refusal; };

describe("finding somebody to invite", () => {
  async function open(clubId: string) {
    goTo(`/pilot/clubs/club?id=${clubId}&show=people`);
    await mount(<ClubScreen />);
    await settle();
  }
  const card = () => document.querySelector("form")!.closest("section")!;
  async function find(text: string) {
    await act(async () => { document.querySelector("input")!.value = text; button("Find").click(); });
    await settle();
  }

  const words = () => card().querySelector('[role="status"]')?.textContent;
  /** Lets the start of their handle find this person. */
  const showsOpenly = (...who: string[]) => { for (const one of who) here.server.clubs.members.get(member(one))!.audience = "everyone"; };

  it("finds by the whole handle and invites, and the invite shows on the list", async () => {
    const clubId = await here.server.start("private");
    await open(clubId);
    await find("@BO_test");
    expect([card().querySelector("li")?.textContent, focused()]).toEqual(["Bo @bo_testInvite", "1 person for “bo_test”."]);
    await press("Invite");
    expect([card().querySelector("li")?.textContent, focused()]).toEqual(["Bo @bo_testInvited. They say yes or no themselves.", "Invited. They say yes or no themselves."]);
    expect([await place(bo, clubId), document.body.textContent?.includes("InvitedThey haven’t answered yet.Bo")]).toEqual(["invited", true]);
  });

  it("says so when there is nobody else, and leaves the reader out", async () => {
    showsOpenly(ana);
    await open(await here.server.start("public"));
    await find("ana");
    expect(words()).toBe("We found nobody else for “ana”. If that is only the start of their handle, type the whole of it.");
  });

  it("finds only an open profile by the start of its handle, and never says that somebody isn't there", async () => {
    await open(await here.server.start("public"));
    await find("bo_");
    expect([words()?.includes("type the whole of it"), card().querySelector("li")]).toEqual([true, null]);
    showsOpenly(bo);
    await find("bo_");
    expect([words(), card().querySelector("li")?.textContent]).toEqual(["1 person for “bo_”.", "Bo @bo_testInvite"]);
  });

  it("says when there may be more of them", async () => {
    for (let n = 10; n < 31; n += 1) here.server.clubs.join({ accountId: uuid(n), memberId: member(uuid(n)), handle: `guest_${n}`, displayName: `G${n}`, audience: "everyone" });
    await open(await here.server.start("public"));
    await find("guest");
    expect([words(), card().querySelectorAll("li").length]).toEqual(["The first 20 people for “guest”. Type more of the handle to find others.", 20]);
    await find("guest_1");
    expect(words()).toBe("10 people for “guest_1”.");
  });

  it.each(["", "a", "two words"])("asks for a handle instead of %j", async (text) => {
    await open(await here.server.start("public"));
    await find(text);
    expect([alertText()?.includes("letters of their handle"), document.activeElement, here.server.searches]).toEqual([true, document.querySelector("input"), []]);
  });

  it("shows why it can't look, with the way on", async () => {
    await open(await here.server.start("public"));
    here.server.nextRead = [Response.json({ code: "PEOPLE_AGE_NEEDED", message: "x" }, { status: 403 })];
    await find("bo_test");
    expect([alertText() !== null, link("Open your profile") !== null]).toEqual([true, true]);
  });

  it("looks again after no answer, and drops the people of the search before", async () => {
    showsOpenly(bo, cy);
    await open(await here.server.start("public"));
    await find("bo_");
    here.server.nextRead = [noAnswer()];
    await find("cy_");
    expect([alertText()?.startsWith("We couldn’t load this."), card().querySelector("li"), document.activeElement === document.querySelector("input")]).toEqual([true, null, false]);
    expect(focused()).toBe(alertText());
    await press("Try again");
    expect([card().querySelector("li")?.textContent, focused()]).toEqual(["Cy @cy_testInvite", "1 person for “cy_”."]);
  });

  it("takes the people of the last search away while it looks for others, so that no answer about them is lost", async () => {
    showsOpenly(bo, cy);
    await open(await here.server.start("public"));
    await find("bo_");
    const release = holdBack((url) => url.includes("handle=cy_"));
    await find("cy_");
    expect([card().querySelector('[role="status"]')?.textContent, card().querySelector("li")]).toEqual(["Looking…", null]);
    await release();
    expect(card().querySelector("li")?.textContent).toBe("Cy @cy_testInvite");
  });

  it("says that the club is closed when another organiser closed it before the invite", async () => {
    const clubId = await here.server.start("private");
    await here.server.run(ana, { kind: "admit_person", clubId, memberId: member(bo), from: "none" });
    await here.server.run(bo, { kind: "join_club", clubId });
    for (const by of [ana, bo]) await here.server.run(by, { kind: "set_role", clubId, memberId: member(bo), role: "organiser" });
    here.server.signedIn = bo;
    await open(clubId);
    await find("cy_test");
    await here.server.run(ana, { kind: "close_club", clubId });
    await press("Invite");
    expect([document.querySelector("form"), document.body.textContent?.includes("This club is closed, so nobody new can come in.")]).toEqual([null, true]);
  });

  it.each(["taken back", "turned down"])("lets somebody be invited again after the invite was %s", async (how) => {
    const clubId = await here.server.start("private");
    await open(clubId);
    await find("bo_test");
    await press("Invite");
    expect(buttons()).not.toContain("Invite");
    if (how === "taken back") await press("Take the invite back");
    else { await here.server.run(bo, { kind: "leave_club", clubId }); await comeBack(); }
    expect(card().querySelector("li")?.textContent).toBe("Bo @bo_testInvite");
    await press("Invite");
    expect([card().querySelector("li")?.textContent, await place(bo, clubId)]).toEqual(["Bo @bo_testInvited. They say yes or no themselves.", "invited"]);
  });

  it("doesn't take a tap for the next person after what became of an invite moved the buttons", async () => {
    const tapAfter = stopClock();
    showsOpenly(bo, cy);
    here.server.clubs.members.get(member(cy))!.handle = "bo_two";
    await open(await here.server.start("private"));
    await find("bo_");
    // The lists are slower than the words.
    const release = holdBack(isRead("club"));
    await tapAfter(1000, button("Invite"));
    await tapAfter(200, button("Invite"));
    expect(here.server.sent).toHaveLength(1);
    await tapAfter(1000, button("Invite"));
    expect(here.server.sent).toHaveLength(2);
    await release();
  });

  it("offers an invite again after another search, and leaves somebody alone who went on to it", async () => {
    await open(await here.server.start("private"));
    await find("bo_test");
    const release = holdBack(isCommand);
    await press("Invite");
    document.querySelector("input")!.focus();
    await release();
    expect([card().textContent?.includes("Invited."), document.activeElement === document.querySelector("input")]).toEqual([true, true]);
    await find("bo_test");
    await press("Invite");
    expect(card().textContent).toContain("They’re already invited, and haven’t answered yet.");
  });

  it.each([null, "SAFETY_SLOW_DOWN"] as const)("drops what the lists said before, which was %s", async (code) => {
    const clubId = await here.server.start("request");
    await here.server.run(bo, { kind: "join_club", clubId });
    await open(clubId);
    await find("cy_test");
    if (code) here.server.next = [refusal(code)];
    await press("Let in");
    const said = () => [section("Asking to join")?.textContent?.includes("joined the club."), alertText()?.includes("many times") ?? false];
    expect(said()).toEqual([code === null, code !== null]);
    await press("Invite");
    expect(said()).toEqual([code === null ? undefined : false, false]);
  });

  it.each(["cy_test", "nobody_at_all"])("doesn't take a tap for a button that an answer has just moved there: %s", async (handle) => {
    const tapAfter = stopClock(), clubId = await here.server.start("request");
    await here.server.run(bo, { kind: "join_club", clubId });
    await open(clubId);
    const release = holdBack((url) => url.includes("handle="));
    await find(handle);
    await tapAfter(5000, document.querySelector("h1")!);
    await release();
    await tapAfter(200, button("Let in"));
    expect(here.server.sent).toEqual([]);
  });

  it("shows the club as it is now when an invite is refused", async () => {
    const clubId = await here.server.start("private");
    await here.server.run(ana, { kind: "admit_person", clubId, memberId: member(bo), from: "none" });
    await here.server.run(bo, { kind: "join_club", clubId });
    await here.server.run(ana, { kind: "set_role", clubId, memberId: member(bo), role: "organiser" });
    await here.server.run(bo, { kind: "set_role", clubId, memberId: member(bo), role: "organiser" });
    here.server.signedIn = bo;
    await open(clubId);
    await find("cy_test");
    await here.server.run(ana, { kind: "set_role", clubId, memberId: member(bo), role: "member" });
    await press("Invite");
    expect([document.querySelector("form"), section("Who is in") !== undefined, document.body.textContent?.includes("You don’t run this club any more, so you see only who is in it.")]).toEqual([null, true, true]);
  });

  it.each([["a return to the tab", comeBack], ["a press on a list", () => press("Let in")]])("tells what became of an invite that was on its way at %s", async (_what, happens) => {
    const clubId = await here.server.start("request");
    await here.server.run(bo, { kind: "join_club", clubId });
    await open(clubId);
    for (const [next, words] of [[refusal("SAFETY_SLOW_DOWN"), "many times"], ["lost", "we don’t know if this was saved"], [null, "Invited. They say yes or no themselves."]] as const) {
      await find("cy_test");
      const release = holdBack((_url, init) => String(init.body).includes(member(cy)), 1);
      here.server.next = next ? [next] : [];
      await press("Invite");
      if (button("Let in") || happens === comeBack) await happens();
      expect([button("Inviting…")?.disabled, card().textContent?.includes(words)]).toEqual([true, false]);
      await release();
      expect(card().textContent).toContain(words);
      // By the next visit it may be untrue.
      await comeBack();
      expect([card().textContent?.includes(words), button("Invite") !== undefined]).toEqual([false, true]);
    }
  });

  it("lets nobody search for the next one while an invite is on its way, so that a refusal is told", async () => {
    showsOpenly(bo, cy);
    await open(await here.server.start("private"));
    await find("bo_");
    here.server.next = [refusal("SAFETY_SLOW_DOWN"), refusal("SAFETY_SLOW_DOWN")];
    const release = holdBack(isCommand);
    await press("Invite");
    expect(button("Find").disabled).toBe(true);
    await find("cy_");
    await release();
    expect([card().querySelector("li")?.textContent?.startsWith("Bo"), alertText()?.includes("many times"), button("Find").disabled]).toEqual([true, true, false]);
    await find("cy_");
    await press("Invite");
    expect([card().querySelector("li")?.textContent?.startsWith("Cy"), button("Find").disabled]).toEqual([true, false]);
  });

  it("leaves alone what a press after it was told, when its own answer comes later", async () => {
    const clubId = await here.server.start("request");
    await here.server.run(bo, { kind: "join_club", clubId });
    await open(clubId);
    await find("cy_test");
    const release = holdBack(isCommand, 1);
    await press("Invite");
    here.server.next = [refusal("SAFETY_SLOW_DOWN")];
    await press("Let in");
    const refused = alertText();
    expect([refused?.includes("many times"), focused()]).toEqual([true, refused]);
    await release();
    expect([alertText(), focused(), card().textContent?.includes("Invited.")]).toEqual([refused, refused, true]);
  });

  it("drops the words about a wrong handle with the next search", async () => {
    await open(await here.server.start("public"));
    await find("a");
    expect([alertText() !== null, document.querySelector("input")?.getAttribute("aria-invalid")]).toEqual([true, "true"]);
    await find("bo_test");
    expect([alertText(), document.querySelector("input")?.getAttribute("aria-invalid"), words()]).toEqual([null, null, "1 person for “bo_test”."]);
  });

  it("doesn't take a tap for a button that the words about a wrong handle have just moved there", async () => {
    const tapAfter = stopClock(), clubId = await here.server.start("request");
    await here.server.run(bo, { kind: "join_club", clubId });
    await open(clubId);
    await tapAfter(5000, button("Find"));
    await tapAfter(200, button("Let in"));
    expect([alertText() !== null, here.server.sent]).toEqual([true, []]);
  });

  it("isn't there for a member who doesn't run the club", async () => {
    const clubId = await here.server.start("public");
    await here.server.run(bo, { kind: "join_club", clubId });
    here.server.signedIn = bo;
    await open(clubId);
    expect(document.querySelector("form")).toBeNull();
  });
});

describe("the panel on a person's page", () => {
  const show = async (memberId: string, accountId: string | null = ana, isMe = false) => {
    const page = await mount(<PersonPanel memberId={memberId} accountId={accountId} isMe={isMe} />);
    await settle();
    return page;
  };

  it("offers only the open clubs that the reader runs", async () => {
    const [first, second, closed] = [await here.server.start("public", "Porto Pours"), await here.server.start("private", "Secret Sippers"), await here.server.start("public", "Old Corks")];
    await here.server.run(ana, { kind: "close_club", clubId: closed });
    await here.server.run(cy, { kind: "start_club", name: "Not mine", about: null, area: null, access: "public" }, { kind: "join_club", clubId: first });
    const page = await show(member(cy));
    expect(page.textContent).toBe("Invite to a clubSecret SippersInvitePorto PoursInvite");
    await act(async () => { document.querySelector<HTMLButtonElement>('[aria-label="Invite to Secret Sippers"]')!.click(); });
    await settle();
    await press("Invite");
    expect(page.textContent).toBe("Invite to a clubSecret SippersInvited. They say yes or no themselves.Porto PoursThey’re already in this club.");
    expect(await place(cy, second)).toBe("invited");
  });

  it("offers a club that the reader started before their fifty latest places", async () => {
    const own = await here.server.start("private", "Long Ago");
    for (let n = 1; n <= 50; n += 1) {
      here.server.time.now += 3_600_001;
      const clubId = await here.server.run(cy, { kind: "start_club", name: `Club ${n}`, about: null, area: null, access: "public" });
      await here.server.run(ana, { kind: "join_club", clubId });
    }
    const page = await show(member(bo));
    expect([page.textContent, here.server.reads]).toEqual(["Invite to a clubLong AgoInvite", ["mine", "mine"]]);
    await press("Invite");
    expect(await place(bo, own)).toBe("invited");
  });

  it("lets in somebody who had asked, and says so, and says it of an invite that stands", async () => {
    const [asks, invited] = [await here.server.start("request", "Garage Reds"), await here.server.start("private", "Secret Sippers")];
    await here.server.run(bo, { kind: "join_club", clubId: asks });
    await here.server.run(ana, { kind: "admit_person", clubId: invited, memberId: member(bo), from: "none" });
    const page = await show(member(bo));
    await press("Invite");
    await press("Invite");
    expect(page.textContent).toBe("Invite to a clubSecret SippersThey’re already invited, and haven’t answered yet.Garage RedsThey had asked to join, so they’re in now.");
  });

  it("says why somebody can't be invited, beside that club", async () => {
    await here.server.start("private", "Secret Sippers");
    const page = await show(member(bo));
    here.server.next = [refusal("SAFETY_SLOW_DOWN")];
    await press("Invite");
    expect([page.querySelector("li [role=alert]")?.textContent?.includes("many times"), buttons()]).toEqual([true, ["Invite"]]);
  });

  it("says no more what came of an invite after a return to the tab, because it may be untrue by then", async () => {
    const clubId = await here.server.start("private", "Secret Sippers"), page = await show(member(bo));
    await press("Invite");
    expect(page.textContent).toContain("Invited.");
    await here.server.run(ana, { kind: "remove_person", clubId, memberId: member(bo), from: "invited" });
    await here.server.start("private", "New Corks");
    await comeBack();
    expect(page.textContent).toBe("Invite to a clubNew CorksInviteSecret SippersInvite");
  });

  it("says that the clubs didn't come, and finds them at the next try", async () => {
    await here.server.start("private", "Secret Sippers");
    here.server.nextRead = [noAnswer()];
    const page = await show(member(bo));
    expect([page.textContent?.startsWith("Invite to a clubWe couldn’t load this."), buttons()]).toEqual([true, ["Try again"]]);
    await press("Try again");
    expect(page.textContent).toBe("Invite to a clubSecret SippersInvite");
  });

  it("says nothing before it is known that there is a club", async () => {
    await here.server.start("private");
    const release = holdBack(isRead("mine")), page = await show(member(bo));
    expect(page.textContent).toBe("");
    await release();
    expect(page.textContent).toContain("Tuesday Tasters");
  });

  it("stays, and keeps the keyboard, while the clubs are read again", async () => {
    await here.server.start("private", "Long Ago");
    for (let n = 1; n <= 50; n += 1) {
      here.server.time.now += 3_600_001;
      await here.server.run(ana, { kind: "join_club", clubId: await here.server.run(bo, { kind: "start_club", name: `Club ${n}`, about: null, area: null, access: "public" }) });
    }
    here.server.nextRead = [noAnswer()];
    const page = await show(member(bo)), drawn: (string | null)[] = [], watch = new MutationObserver(() => { drawn.push(page.textContent); });
    const release = holdBack(isRead("mine"));
    watch.observe(page, { childList: true, subtree: true, characterData: true });
    await press("Try again");
    expect([page.textContent, focused()]).toEqual(["Invite to a clubLoading…", "Invite to a club"]);
    await release();
    watch.disconnect();
    // The club that they run is on the second page, and nothing goes in between.
    expect([page.textContent, focused(), drawn.includes("")]).toEqual(["Invite to a clubLong AgoInvite", "Invite to a club", false]);
  });

  it("says that only the older clubs didn't come, and asks for nothing by itself then", async () => {
    await here.server.start("private", "Long Ago");
    for (let n = 1; n <= 50; n += 1) {
      here.server.time.now += 3_600_001;
      await here.server.start("public", `Club ${n}`);
    }
    const real = fetch;
    vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => (url.includes("after=") ? noAnswer() : real(url, init)));
    const page = await show(member(bo));
    expect([page.querySelectorAll("li").length, page.querySelectorAll('[role="alert"]').length]).toEqual([50, 1]);
    vi.stubGlobal("fetch", real);
    await press("Try again");
    expect([page.querySelectorAll("li").length, alertText()]).toEqual([51, null]);
  });

  it.each(["not_ready", "PEOPLE_NOT_JOINED"])("stays away when the answer is %s", async (code) => {
    here.server.nextRead = [Response.json({ code, message: "x" }, { status: 503 })];
    expect((await show(member(bo))).textContent).toBe("");
  });

  it("shows nothing to a visitor, on the reader's own page, or to somebody who runs no club", async () => {
    await here.server.start("public");
    expect([(await show(member(bo), null)).textContent, (await show(member(ana), ana, true)).textContent, here.server.reads]).toEqual(["", "", []]);
    here.server.signedIn = bo;
    expect([(await show(member(ana), bo)).textContent, buttons()]).toEqual(["", []]);
  });
});
