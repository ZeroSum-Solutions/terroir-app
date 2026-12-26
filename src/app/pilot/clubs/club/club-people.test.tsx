import { act } from "react";
import { describe, expect, it, vi } from "vitest";

import { cleanup, mount } from "@/test/render";

import {
  alertText, ana, bo, button, buttons, comeBack, crowd, cy, eachTest, focused, goTo, holdBack, isCommand, isRead, link, member, noAnswer, press, pressOn, refusal, section, settle, stopClock,
  uuid,
} from "../clubs-test-helpers";
import { ClubScreen } from "./club-screen";

vi.mock("next/navigation", async () => (await import("../clubs-test-helpers")).navigation);
const here = eachTest(ana);

async function open(clubId: string) {
  goTo(`/pilot/clubs/club?id=${clubId}&show=people`);
  const page = await mount(<main><ClubScreen /></main>);
  await settle();
  return page;
}
/** The names on each list that shows, and what is said there. */
const lists = () => Object.fromEntries([...document.querySelectorAll("section")].filter((one) => !one.querySelector("form")).map((one) => [one.querySelector("h2")!.textContent, [...one.querySelectorAll("li bdi")].map((name) => name.textContent).join(" ")]));
const said = (title: string) => section(title)?.querySelector('[role="status"]')?.textContent;
const named = (label: string) => document.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`);
async function pressNamed(label: string) {
  const found = named(label);
  if (!found) throw new Error(`No button "${label}"`);
  await act(async () => { found.click(); });
  await settle();
}
const join = (clubId: string, ...people: string[]) => people.reduce(async (before, who) => { await before; await here.server.run(who, { kind: "join_club", clubId }); }, Promise.resolve());
const byAna = (clubId: string, ...steps: ({ kind: "admit_person"; from: "none" | "asked" } | { kind: "remove_person"; from: "asked" | "member" | "invited" } | { kind: "set_role"; role: "organiser" | "member" })[]) =>
  here.server.run(ana, ...steps.map((step) => ({ clubId, memberId: member(bo), ...step })));
/** The rows of a list with the words that stand among them. */
const rows = (title: string) => [...section(title)?.querySelectorAll("li") ?? []].map((row) => row.textContent?.replaceAll(/[\u2068\u2069]/g, "").replace(/ @.*/, ""));
const organiser = async (clubId: string, who: string) => { for (const by of [ana, who]) await here.server.run(by, { kind: "set_role", clubId, memberId: member(who), role: "organiser" }); };

/** The club itself has no answer until the function that this returns is called. */
function clubDown() {
  const real = fetch;
  vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => (isRead("club")(url) ? noAnswer() : real(url, init)));
  return () => vi.stubGlobal("fetch", real);
}

describe("the people of a club", () => {
  it("shows a member who is in and who runs it, and nothing to press", async () => {
    const clubId = await here.server.start("public");
    await join(clubId, bo, cy);
    here.server.signedIn = bo;
    const page = await open(clubId);
    expect([lists(), buttons()]).toEqual([{ "Who is in": "Ana Bo Cy" }, []]);
    expect(page.textContent).toContain("Ana @ana_testRuns this club");
    expect(page.textContent).toContain("Bo @bo_testYou");
    expect([link("Cy")?.getAttribute("href"), link("Back to")?.getAttribute("href")]).toEqual([`/pilot/people?id=${member(cy)}`, `/pilot/clubs/club?id=${clubId}`]);
  });

  it("shows nobody to a person who isn't in, and reads no list", async () => {
    const clubId = await here.server.start("public");
    here.server.signedIn = bo;
    const page = await open(clubId);
    expect([page.textContent?.includes("Only members of this club can see who is in it."), here.server.reads]).toEqual([true, ["club"]]);
  });

  it("lets in whoever asks, and goes on at the next one who waits", async () => {
    const clubId = await here.server.start("request");
    await join(clubId, bo, cy);
    await open(clubId);
    expect(lists()).toEqual({ "Asking to join": "Bo Cy", "Who is in": "Ana" });
    named("Let in: Bo")!.focus();
    await pressNamed("Let in: Bo");
    expect([lists(), said("Asking to join")]).toEqual([{ "Asking to join": "Cy", "Who is in": "Ana Bo" }, "\u2068Bo\u2069 joined the club."]);
    expect(focused()).toContain("Cy @cy_test");
    // By the next check the words may be untrue.
    await comeBack();
    expect(said("Asking to join")).toBe("");
  });

  it("goes on where the row was, and shows there what was done, because the top can be far away", async () => {
    const clubId = await here.server.start("request"), seen: (string | null)[] = [];
    await crowd(here.server, clubId, 4);
    await open(clubId);
    HTMLElement.prototype.scrollIntoView = function scrollIntoView(this: HTMLElement) { seen.push(this.textContent); };
    await pressNamed("Let in: G11");
    expect([rows("Asking to join"), focused()?.includes("@guest_12")]).toEqual([["G10", "G11 joined the club.G12", "G13"], true]);
    // The words among the rows are for the eye. They are heard once, from the line under the title.
    expect(section("Asking to join")?.querySelector('[role="status"]')?.className).toBe("sr-only");
    expect([section("Asking to join")?.querySelector("li p[aria-hidden]")?.textContent, seen.at(-1)?.includes("@guest_12")]).toEqual([said("Asking to join"), true]);
    await pressNamed("Let in: G13");
    expect([rows("Asking to join"), focused()?.includes("@guest_12")]).toEqual([["G10", "G13 joined the club.G12"], true]);
    Reflect.deleteProperty(HTMLElement.prototype, "scrollIntoView");
  });

  it("doesn't call somebody back who went on to something else", async () => {
    const clubId = await here.server.start("request");
    await join(clubId, bo, cy);
    await open(clubId);
    const release = holdBack(isCommand);
    await pressNamed("Let in: Bo");
    link("Back to")!.focus();
    await release();
    expect([said("Asking to join"), document.activeElement === link("Back to")]).toEqual(["\u2068Bo\u2069 joined the club.", true]);
  });

  it("still says what was done to somebody who looked at another tab meanwhile", async () => {
    const clubId = await here.server.start("request");
    await join(clubId, bo);
    await open(clubId);
    const release = holdBack(isCommand);
    await pressNamed("Let in: Bo");
    await comeBack();
    await release();
    expect(said("Asking to join")).toBe("\u2068Bo\u2069 joined the club.");
  });

  it("says of a closed club nothing about coming back", async () => {
    const clubId = await here.server.start("public"), promise = "They can come back only if you invite them.";
    await join(clubId, bo);
    await byAna(clubId, { kind: "remove_person", from: "member" });
    const page = await open(clubId);
    expect(page.textContent).toContain(promise);
    await here.server.run(ana, { kind: "close_club", clubId });
    await comeBack();
    expect([lists()["Out of the club"], page.textContent?.includes(promise), page.textContent?.includes("This club is closed, so nobody new can come in.")]).toEqual(["Bo", false, true]);
  });

  it("goes on at the next person after a question that was answered", async () => {
    const clubId = await here.server.start("request");
    await crowd(here.server, clubId, 3);
    await open(clubId);
    await pressNamed("Turn down: G11");
    await pressOn(named("Turn down: G11"));
    expect([rows("Asking to join").length, document.activeElement?.tagName, focused()?.includes("@guest_12")]).toEqual([2, "LI", true]);
  });

  it("speaks of somebody whose name can't be shown without a name", async () => {
    const clubId = await here.server.start("request");
    await join(clubId, bo);
    here.server.clubs.members.get(member(bo))!.consent = "withdrawn";
    await open(clubId);
    await pressNamed("Let in: somebody whose name is hidden");
    expect(said("Asking to join")).toBe("They joined the club.");
  });

  it("asks before it turns somebody down, who can then only be invited", async () => {
    const clubId = await here.server.start("request");
    await join(clubId, bo);
    await open(clubId);
    await pressNamed("Turn down: Bo");
    expect([here.server.sent, section("Asking to join")?.textContent?.includes("They can’t ask again, unless an organiser invites them. We don’t tell them.")]).toEqual([[], true]);
    await pressNamed("Turn down: Bo");
    expect([lists(), said("Asking to join")]).toEqual([{ "Asking to join": "", "Who is in": "Ana", "Out of the club": "Bo" }, "You turned \u2068Bo\u2069 down."]);
    await pressNamed("Invite again: Bo");
    expect(lists()).toEqual({ "Who is in": "Ana", Invited: "Bo", "Out of the club": "" });
    expect(section("Invited")?.textContent).toContain("They haven’t answered yet.");
    await pressNamed("Take the invite back: Bo");
    expect(lists()).toEqual({ "Who is in": "Ana", Invited: "", "Out of the club": "Bo" });
    expect(section("Invited")?.textContent).toBe("InvitedYou took the invite back.");
  });

  it.each([["public", "Who is in", "Show more members"], ["request", "Asking to join", "Show more people who ask"]] as const)("come fifty at a time (%s)", async (access, title, more) => {
    const clubId = await here.server.start(access);
    await crowd(here.server, clubId, 52);
    await open(clubId);
    expect(section(title)?.querySelectorAll("li")).toHaveLength(50);
    await press(more);
    expect(section(title)?.querySelectorAll("li")).toHaveLength(access === "public" ? 53 : 52);
    expect(focused()).toContain(access === "public" ? "G59 @guest_59" : "G60 @guest_60");
  });

  it("puts a member out after a second press, and gives the focus back after a no", async () => {
    const clubId = await here.server.start("public");
    await join(clubId, bo);
    await open(clubId);
    await pressNamed("Change: Bo");
    expect(document.activeElement?.getAttribute("aria-label")).toBe("Bo");
    await press("Cancel");
    expect([document.activeElement, here.server.sent]).toEqual([named("Change: Bo"), []]);
    await pressNamed("Change: Bo");
    await pressNamed("Put out: Bo");
    expect([lists(), said("Who is in")]).toEqual([{ "Who is in": "Ana", "Out of the club": "Bo" }, "\u2068Bo\u2069 is out of the club."]);
  });
});

describe("another organiser who was first", () => {
  it.each([
    ["invited somebody who took their request back", "\u2068Bo\u2069 can say yes or no to the invite now.", async (clubId: string) => {
      await here.server.run(bo, { kind: "leave_club", clubId });
      await byAna(clubId, { kind: "admit_person", from: "none" });
    }],
    ["let somebody in", "\u2068Bo\u2069 is already in this club.", (clubId: string) => byAna(clubId, { kind: "admit_person", from: "asked" })],
  ])("%s: the page says how it is", async (_what, words, happens) => {
    const clubId = await here.server.start("request");
    await join(clubId, bo);
    await open(clubId);
    await happens(clubId);
    await pressNamed("Let in: Bo");
    expect(said("Asking to join")).toBe(words);
  });

  it("invited somebody again who is in by now", async () => {
    const clubId = await here.server.start("public");
    await join(clubId, bo);
    await byAna(clubId, { kind: "remove_person", from: "member" });
    await open(clubId);
    await byAna(clubId, { kind: "admit_person", from: "none" });
    await join(clubId, bo);
    await pressNamed("Invite again: Bo");
    expect([said("Out of the club"), lists()["Who is in"]]).toEqual(["\u2068Bo\u2069 is already in this club.", "Ana Bo"]);
  });

  it("offered the role: nobody reads that they did it themselves, and a yes meanwhile is told", async () => {
    const clubId = await here.server.start("public");
    await join(clubId, bo);
    await open(clubId);
    await organiser(clubId, bo);
    await pressNamed("Change: Bo");
    await pressNamed("Ask to run it too: Bo");
    expect(said("Who is in")).toBe("\u2068Bo\u2069 already runs this club.");
    await byAna(clubId, { kind: "set_role", role: "member" }, { kind: "set_role", role: "organiser" });
    await comeBack();
    await pressNamed("Change: Bo");
    expect(document.querySelector('[role="group"]')?.textContent).toContain("They were asked to run the club too, and haven’t answered yet.");
    await here.server.run(bo, { kind: "set_role", clubId, memberId: member(bo), role: "organiser" });
    await pressNamed("Take the offer back: Bo");
    expect(said("Who is in")).toBe("\u2068Bo\u2069 is a member and doesn’t run the club.");
  });
});

describe("the role of organiser", () => {
  it("is offered, taken back, and taken away from a later organiser", async () => {
    const clubId = await here.server.start("public");
    await join(clubId, bo);
    await open(clubId);
    await pressNamed("Change: Bo");
    expect(document.querySelector('[role="group"]')?.textContent).toContain("As long as you run the club too, they can’t put you out or close it.");
    await pressNamed("Ask to run it too: Bo");
    expect([said("Who is in"), section("Who is in")?.textContent?.includes("Asked to run it too")]).toEqual(["\u2068Bo\u2069 can say yes or no now.", true]);
    await pressNamed("Change: Bo");
    await pressNamed("Take the offer back: Bo");
    expect(section("Who is in")?.textContent).not.toContain("Asked to run it too");
    await organiser(clubId, bo);
    await cleanup();
    await open(clubId);
    await pressNamed("Change: Bo");
    await pressNamed("Take the role back: Bo");
    expect(await here.server.clubs.as(bo).read({ view: "club", clubId })).toMatchObject({ value: { me: { place: "member" } } });
  });

  it("can be given up, and the other lists go with it", async () => {
    const clubId = await here.server.start("request");
    await join(clubId, bo);
    await here.server.run(ana, { kind: "admit_person", clubId, memberId: member(bo), from: "asked" });
    await organiser(clubId, bo);
    await join(clubId, cy);
    await open(clubId);
    await pressNamed("Change: Ana");
    expect(document.querySelector('[role="group"]')?.textContent).toContain("Whoever runs the club then can put you out or close it");
    await pressNamed("Stop running it: Ana");
    expect([lists(), said("Who is in"), alertText(), buttons()]).toEqual([{ "Who is in": "Ana Bo" }, "You don’t run the club any more.", null, []]);
    expect(document.body.textContent).not.toContain("so you see only who is in it");
  });

  it("gives nothing to press about an earlier organiser", async () => {
    const clubId = await here.server.start("public");
    await join(clubId, bo);
    await organiser(clubId, bo);
    here.server.signedIn = bo;
    expect((await open(clubId)).textContent).toMatch(/Ana @ana_testRuns this club.*Bo @bo_testYou run this club/);
    expect([named("Change: Ana"), named("Change: Bo") !== null]).toEqual([null, true]);
  });
});

describe("what was open when something changed", () => {
  it("closes a box that has nothing left in it, and keeps the keyboard's place", async () => {
    const clubId = await here.server.start("public");
    await join(clubId, bo, cy);
    await organiser(clubId, bo);
    here.server.signedIn = bo;
    await open(clubId);
    await pressNamed("Change: Cy");
    await byAna(clubId, { kind: "set_role", role: "member" });
    await comeBack();
    expect([document.querySelector('[role="group"]'), buttons(), document.activeElement !== document.body]).toEqual([null, [], true]);
    await byAna(clubId, { kind: "set_role", role: "organiser" });
    await here.server.run(bo, { kind: "set_role", clubId, memberId: member(bo), role: "organiser" });
    await comeBack();
    expect([document.querySelector('[role="group"]'), named("Change: Cy") !== null]).toEqual([null, true]);
  });

  it("tells somebody that the role is gone who got it while the page was open", async () => {
    const clubId = await here.server.start("public"), gone = "You don’t run this club any more, so you see only who is in it.";
    await join(clubId, bo);
    here.server.signedIn = bo;
    const page = await open(clubId);
    expect(page.textContent).not.toContain(gone);
    await organiser(clubId, bo);
    await comeBack();
    expect(document.querySelector("form")).not.toBeNull();
    await byAna(clubId, { kind: "set_role", role: "member" });
    await comeBack();
    expect(page.textContent).toContain(gone);
  });
});

describe("when something goes wrong", () => {
  it("says that somebody's place changed, and shows the lists as they are now", async () => {
    const clubId = await here.server.start("request");
    await join(clubId, bo);
    await open(clubId);
    await here.server.run(bo, { kind: "leave_club", clubId });
    await pressNamed("Let in: Bo");
    expect([alertText()?.startsWith("This person's place in the club changed"), lists()]).toEqual([true, { "Asking to join": "", "Who is in": "Ana" }]);
  });

  it("looks again after an answer that never came, and says so", async () => {
    here.server.next = ["lost", "saved but lost"];
    const clubId = await here.server.start("request");
    await join(clubId, bo);
    await open(clubId);
    const release = holdBack(isRead("people"));
    await pressNamed("Let in: Bo");
    expect([alertText()?.includes("we don’t know if this was saved"), lists()["Asking to join"]]).toEqual([true, "Bo"]);
    await release();
    for (const now of [{ "Asking to join": "Bo", "Who is in": "Ana" }, { "Asking to join": "", "Who is in": "Ana Bo" }]) {
      expect([alertText()?.startsWith("We didn’t get a clear answer, so we looked again."), lists()]).toEqual([true, now]);
      if (now["Asking to join"]) await pressNamed("Let in: Bo");
    }
  });

  it("offers nothing more about somebody until the list is read again", async () => {
    const clubId = await here.server.start("request");
    await join(clubId, bo, cy);
    await open(clubId);
    here.server.nextRead = [noAnswer()];
    const release = holdBack(isRead("people"));
    await pressNamed("Let in: Bo");
    expect([said("Asking to join"), named("Let in: Bo"), named("Let in: Cy") !== null]).toEqual(["\u2068Bo\u2069 joined the club.", null, true]);
    await pressNamed("Let in: Cy");
    expect([said("Asking to join"), named("Let in: Bo"), named("Let in: Cy")]).toEqual(["\u2068Cy\u2069 joined the club.", null, null]);
    await release();
    expect(lists()).toEqual({ "Asking to join": "", "Who is in": "Ana Bo Cy" });
  });

  it("offers it again once the list is read, also while it is read after the next person", async () => {
    const clubId = await here.server.start("public");
    await join(clubId, bo, cy);
    await open(clubId);
    const offer = async (who: string) => { await pressNamed(`Change: ${who}`); await pressNamed(`Ask to run it too: ${who}`); };
    await offer("Bo");
    expect(named("Change: Bo")).not.toBeNull();
    const release = holdBack(isRead("people"));
    await offer("Cy");
    expect([named("Change: Bo") !== null, named("Change: Cy")]).toEqual([true, null]);
    await release();
    expect(named("Change: Cy")).not.toBeNull();
  });

  it.each(["Turn down", "Let in"])("leaves somebody at the next person who pressed %s there before the list came", async (words) => {
    const clubId = await here.server.start("request");
    await crowd(here.server, clubId, 3);
    await open(clubId);
    const release = holdBack(isRead("people"));
    await pressNamed("Let in: G10");
    here.server.next = [refusal("SAFETY_SLOW_DOWN")];
    await act(async () => named(`${words}: G12`)!.focus());
    await pressNamed(`${words}: G12`);
    const at = document.activeElement;
    expect(at?.closest("li")?.textContent).toContain("G12");
    await release();
    expect([document.activeElement === at, rows("Asking to join").length]).toEqual([true, 2]);
  });

  it("says that the role is gone when another organiser took it back", async () => {
    const clubId = await here.server.start("request");
    await join(clubId, bo);
    await here.server.run(ana, { kind: "admit_person", clubId, memberId: member(bo), from: "asked" });
    await organiser(clubId, bo);
    await join(clubId, cy);
    here.server.signedIn = bo;
    const page = await open(clubId);
    await here.server.run(ana, { kind: "set_role", clubId, memberId: member(bo), role: "member" });
    await pressNamed("Let in: Cy");
    expect([page.textContent?.includes("You don’t run this club any more, so you see only who is in it."), lists(), buttons()]).toEqual([true, { "Who is in": "Ana Bo" }, []]);
  });

  it.each([["more of a list", true], ["the lists, right after the club", false]])("says that the role is gone when it was taken back before the page read %s", async (_what, isMore) => {
    const clubId = await here.server.start("request"), gone = "You don’t run this club any more, so you see only who is in it.", takeBack = () => byAna(clubId, { kind: "set_role", role: "member" });
    await join(clubId, bo);
    await byAna(clubId, { kind: "admit_person", from: "asked" });
    await organiser(clubId, bo);
    await crowd(here.server, clubId, 52);
    here.server.signedIn = bo;
    const release = isMore ? null : holdBack(isRead("club"), 1), page = await open(clubId);
    await takeBack();
    if (release) await release();
    else await press("Show more people who ask");
    expect([page.textContent?.includes(gone), lists(), buttons(), alertText()]).toEqual([true, { "Who is in": "Ana Bo" }, [], null]);
    expect(document.activeElement === document.body).toBe(!isMore);
  });

  it("says nothing on the lists as long as the club, which couldn't be read, is asked again", async () => {
    const clubId = await here.server.start("request");
    await join(clubId, bo);
    await byAna(clubId, { kind: "admit_person", from: "asked" });
    await organiser(clubId, bo);
    here.server.signedIn = bo;
    const first = holdBack(isRead("club"), 1), page = await open(clubId);
    await byAna(clubId, { kind: "set_role", role: "member" });
    // The club that the refused lists ask for.
    const back = clubDown();
    await first();
    expect([alertText()?.startsWith("We couldn’t load this."), Object.keys(lists())]).toEqual([true, ["Who is in"]]);
    back();
    const again = holdBack(isRead("club"));
    await press("Try again");
    expect([alertText(), Object.keys(lists())]).toEqual([null, ["Who is in"]]);
    await again();
    expect([page.textContent?.includes("You don’t run this club any more, so you see only who is in it."), alertText()]).toEqual([true, null]);
  });

  it("says nothing on a list either that stands for another reason, as long as the club is asked again", async () => {
    const clubId = await here.server.start("request");
    await join(clubId, bo);
    await byAna(clubId, { kind: "admit_person", from: "asked" });
    await organiser(clubId, bo);
    await crowd(here.server, clubId, 55);
    here.server.signedIn = bo;
    const page = await open(clubId);
    await pressNamed("Let in: G10");
    await byAna(clubId, { kind: "set_role", role: "member" });
    const again = holdBack(isRead("club"));
    await press("Show more people who ask");
    expect([said("Asking to join"), alertText()]).toEqual(["\u2068G10\u2069 joined the club.", null]);
    await again();
    expect([page.textContent?.includes("You don’t run this club any more, so you see only who is in it."), alertText()]).toEqual([true, null]);
  });

  it("asks the club only once about a list that is refused, and then the list says why", async () => {
    const clubId = await here.server.start("request");
    await join(clubId, bo);
    const refused = (url: string) => /list=(asked|invited|removed)/.test(url), real = fetch;
    vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => (refused(url) ? refusal("CLUBS_NOT_ORGANISER") : real(url, init)));
    await open(clubId);
    expect([here.server.reads.filter((view) => view === "club").length, section("Asking to join")?.querySelector('[role="alert"]')?.textContent]).toEqual([2, "Only an organiser of this club can do that."]);
  });

  const letIn = () => document.querySelector<HTMLButtonElement>('button[aria-label^="Let in"]'), isMore = (url: string) => url.includes("after=");
  const isSearch = (url: string) => url.startsWith("/api/pilot/people?");
  /** What was pressed first and has its answer late, and what is pressed after it. */
  const slow = {
    "a yes": [letIn, () => holdBack(isCommand, 1)],
    "the list after a yes": [letIn, () => holdBack(isRead("people"))],
    "a refusal": [letIn, () => { here.server.next = [refusal("SAFETY_SLOW_DOWN")]; return holdBack(isCommand, 1); }],
    "more rows": [() => button("Show more people who ask"), () => holdBack(isMore, 1)],
    "no more rows": [() => button("Show more people who ask"), () => { here.server.nextRead = [noAnswer()]; return holdBack(isMore, 1); }],
    Find: [() => button("Find"), () => holdBack(isSearch, 1)],
    "an invite": [() => named("Invite Cy"), () => holdBack(isCommand, 1)],
  } as const;
  const later = {
    Find: [() => button("Find"), () => holdBack(isSearch, 1), /^1 person for /],
    "Invite Cy": [() => named("Invite Cy"), () => holdBack(isCommand, 1), /^Invited\. /],
    "Take the invite back": [() => named("Take the invite back: Bo"), () => holdBack(isCommand, 1), /^Invited$|^You took the invite back\./],
    "Let in": [letIn, () => holdBack(isCommand, 1), /joined the club\./],
    "Show more members": [() => button("Show more members"), () => holdBack(isMore, 1), /^Show more members$|^G/],
  } as const;
  /** A browser takes the focus from a button that is switched off. This one doesn't, but it has only one place for it. */
  async function loseFocus() {
    const away = document.body.appendChild(document.createElement("button"));
    await act(async () => { away.focus(); away.blur(); away.remove(); });
  }

  it.each([
    ...(["a yes", "the list after a yes", "a refusal", "more rows", "no more rows"] as const).flatMap((first) => (["Find", "Invite Cy", "Take the invite back"] as const).map((then) => [first, then] as const)),
    ["a yes", "Show more members"], ["a refusal", "Show more members"], ["more rows", "Show more members"], ["no more rows", "Show more members"],
    ["Find", "Let in"], ["an invite", "Let in"], ["an invite", "Take the invite back"],
  ] as const)("calls nobody back when %s comes only after a press somewhere else: %s", async (first, then) => {
    const clubId = await here.server.start("request");
    await crowd(here.server, clubId, 104);
    for (let n = 10; n < 62; n += 1) await here.server.run(ana, { kind: "admit_person", clubId, memberId: member(uuid(n)), from: "asked" });
    await byAna(clubId, { kind: "admit_person", from: "none" });
    await open(clubId);
    await act(async () => { document.querySelector("input")!.value = "cy_test"; });
    if (first === "an invite" || then === "Invite Cy") await press("Find");
    const [one, holdOne] = slow[first], [other, holdOther, end] = later[then], comes = holdOne();
    await pressOn(one());
    const comesToo = holdOther(), from = one()?.closest("section") ?? section("Invite somebody")!, to = other()!.closest("section")!;
    // No list goes while an answer to a press on it is on its way.
    await pressOn(other());
    await loseFocus();
    await comes();
    expect(from.contains(document.activeElement)).toBe(false);
    await comesToo();
    expect([to.contains(document.activeElement), focused()]).toEqual([true, expect.stringMatching(end)]);
  });

  it("offers nothing about somebody again from a list that was asked for before their own command", async () => {
    const clubId = await here.server.start("request");
    await crowd(here.server, clubId, 3);
    await open(clubId);
    const lists = holdBack(isRead("people"));
    await pressNamed("Let in: G10");
    const club = holdBack(isRead("club"));
    // The list that is on its way still has them.
    await pressNamed("Let in: G11");
    await lists();
    expect([said("Asking to join"), named("Let in: G11"), named("Let in: G12") !== null]).toEqual(["\u2068G11\u2069 joined the club.", null, true]);
    await club();
    expect(rows("Asking to join")).toEqual(["G11 joined the club.G12"]);
  });

  it("doesn't take a tap for a button that another list has just moved there", async () => {
    const tapAfter = stopClock(), clubId = await here.server.start("request");
    await join(clubId, bo);
    const release = holdBack((url) => url.includes("list=asked"));
    await open(clubId);
    // The page has stood for a while when the first list arrives above the others.
    await tapAfter(5000, document.querySelector("h1")!);
    await release();
    await tapAfter(200, named("Let in: Bo")!);
    expect(here.server.sent).toEqual([]);
    await tapAfter(1000, named("Let in: Bo")!);
    await tapAfter(200, named("Change: Bo")!);
    expect([here.server.sent.length, button("Cancel")]).toEqual([1, undefined]);
  });

  it("doesn't take a tap either when only the words in a row have moved the others", async () => {
    const tapAfter = stopClock(), clubId = await here.server.start("private");
    for (const who of [bo, cy]) await here.server.run(ana, { kind: "admit_person", clubId, memberId: member(who), from: "none" });
    await join(clubId, bo);
    await open(clubId);
    await tapAfter(5000, document.querySelector("h1")!);
    await byAna(clubId, { kind: "set_role", role: "organiser" });
    await comeBack();
    expect(section("Who is in")?.textContent).toContain("Asked to run it too");
    await tapAfter(200, named("Take the invite back: Cy")!);
    expect(here.server.sent).toEqual([]);
  });

  it("doesn't take a tap for what a box or a late refusal has just moved there", async () => {
    const tapAfter = stopClock(), clubId = await here.server.start("request");
    await crowd(here.server, clubId, 2);
    await open(clubId);
    await tapAfter(5000, named("Turn down: G10")!);
    await tapAfter(200, named("Turn down: G10")!);
    expect(here.server.sent).toEqual([]);
    await tapAfter(1000, button("Cancel"));
    here.server.next = [refusal("SAFETY_SLOW_DOWN")];
    const release = holdBack(isCommand, 1), read = holdBack(isRead("club"));
    await tapAfter(1000, named("Let in: G10")!);
    await tapAfter(5000, document.querySelector("h1")!);
    await release();
    await tapAfter(200, named("Let in: G11")!);
    expect(here.server.sent).toHaveLength(1);
    await read();
  });

  it("drops a refusal with the next visit, because it may be untrue by then", async () => {
    const clubId = await here.server.start("request");
    await join(clubId, bo);
    await open(clubId);
    here.server.next = [refusal("SAFETY_SLOW_DOWN")];
    await pressNamed("Let in: Bo");
    expect(alertText()).toContain("many times");
    await comeBack();
    expect(alertText()).toBeNull();
  });

  it("doesn't take a tap when a refused invite has moved the lists", async () => {
    const tapAfter = stopClock(), clubId = await here.server.start("request");
    await join(clubId, bo);
    await open(clubId);
    await act(async () => { document.querySelector("input")!.value = "cy_test"; button("Find").click(); });
    await settle();
    here.server.next = [refusal("SAFETY_SLOW_DOWN")];
    const release = holdBack(isRead("club"));
    await tapAfter(1000, button("Invite"));
    await tapAfter(200, named("Let in: Bo")!);
    await release();
    expect(here.server.sent).toHaveLength(1);
  });

  it("drops a refusal with a press on another list, but not what nobody knows yet", async () => {
    const clubId = await here.server.start("request");
    await crowd(here.server, clubId, 2);
    await here.server.run(ana, { kind: "admit_person", clubId, memberId: member(uuid(10)), from: "asked" });
    await here.server.run(ana, { kind: "admit_person", clubId, memberId: member(bo), from: "none" });
    await open(clubId);
    for (const [next, stays] of [[refusal("SAFETY_SLOW_DOWN"), false], ["lost", true]] as const) {
      here.server.next = [next];
      const real = fetch;
      // The lists can't be read again either.
      if (stays) vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => (url.includes("list=asked") ? noAnswer() : real(url, init)));
      await pressNamed("Let in: G11");
      expect(section("Asking to join")?.querySelector("li [role=alert]")).not.toBeNull();
      if (stays) await pressNamed("Change: G10");
      await pressNamed(stays ? "Put out: G10" : "Take the invite back: Bo");
      expect(section("Asking to join")?.querySelector("li [role=alert]") !== null).toBe(stays);
      vi.stubGlobal("fetch", real);
    }
  });

  it("drops a refusal when a question opens or closes, and what was done before it", async () => {
    const clubId = await here.server.start("request");
    await join(clubId, bo, cy);
    await open(clubId);
    await pressNamed("Let in: Bo");
    here.server.next = [refusal("SAFETY_SLOW_DOWN"), refusal("SAFETY_SLOW_DOWN")];
    await pressNamed("Let in: Cy");
    expect([said("Asking to join"), alertText()?.includes("many times")]).toEqual(["", true]);
    await pressNamed("Turn down: Cy");
    expect(alertText()).toBeNull();
    await pressNamed("Turn down: Cy");
    expect(alertText()).toContain("many times");
    await press("Cancel");
    expect(alertText()).toBeNull();
  });

  it("says which list didn't come, and shows the others", async () => {
    const clubId = await here.server.start("public");
    await join(clubId, bo);
    const real = fetch;
    vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => (url.includes("list=members") ? noAnswer() : real(url, init)));
    await open(clubId);
    expect([section("Who is in")?.querySelector('[role="alert"]') !== null, buttons()]).toEqual([true, ["Find", "Try again"]]);
    vi.stubGlobal("fetch", real);
    await press("Try again");
    expect([lists(), focused()]).toEqual([{ "Who is in": "Ana Bo" }, "Who is in"]);
  });

  it("shows a problem beside the person it is about, and only there", async () => {
    const clubId = await here.server.start("request");
    await join(clubId, bo, cy);
    here.server.next = ["lost"];
    await open(clubId);
    await pressNamed("Let in: Cy");
    expect(document.querySelectorAll('[role="alert"]')).toHaveLength(1);
    expect(document.querySelector('[role="alert"]')?.closest("li")?.textContent).toContain("Cy @cy_test");
    expect(button("Let in")).toBeDefined();
  });
});

describe("answers and reads that come late, or not at all", () => {
  const nothingComes = () => { const real = fetch; vi.stubGlobal("fetch", async () => noAnswer()); return () => vi.stubGlobal("fetch", real); };

  it("doesn't take one page more for a second look at somebody", async () => {
    const clubId = await here.server.start("public");
    await crowd(here.server, clubId, 55);
    await open(clubId);
    await pressNamed("Change: G12");
    here.server.next = ["lost"];
    // The lists are read again only after the club.
    const release = holdBack(isRead("club"));
    await pressNamed("Put out: G12");
    await press("Show more members");
    const row = [...section("Who is in")!.querySelectorAll("li")].find((one) => one.textContent?.includes("@guest_12"));
    expect([section("Who is in")!.querySelectorAll("li").length, row?.querySelector("[role=alert]")?.textContent?.includes("we don’t know if this was saved")]).toEqual([56, true]);
    // The whole list was read, so now it is known.
    await release();
    expect(row?.querySelector("[role=alert]")?.textContent).toContain("so we looked again.");
  });

  it("offers nothing about somebody who is out, also when one page more was read", async () => {
    const clubId = await here.server.start("public");
    await crowd(here.server, clubId, 55);
    await open(clubId);
    await pressNamed("Change: G12");
    const release = holdBack(isRead("club"));
    await pressNamed("Put out: G12");
    await press("Show more members");
    expect([lists()["Who is in"].includes("G12"), named("Change: G12"), named("Change: G13") !== null, here.server.sent.length]).toEqual([true, null, true, 1]);
    await release();
    expect(lists()["Who is in"]).not.toContain("G12");
  });

  it("tells a refusal that comes after a press on another list, until the press after that", async () => {
    const clubId = await here.server.start("request");
    await join(clubId, cy);
    here.server.clubs.join({ accountId: uuid(4), memberId: member(uuid(4)), handle: "di_test", displayName: "Di" });
    for (const who of [bo, uuid(4)]) await here.server.run(ana, { kind: "admit_person", clubId, memberId: member(who), from: "none" });
    await open(clubId);
    here.server.next = [refusal("SAFETY_SLOW_DOWN")];
    const release = holdBack(isCommand, 1);
    await pressNamed("Let in: Cy");
    await pressNamed("Take the invite back: Bo");
    expect(alertText()).toBeNull();
    await release();
    expect(section("Asking to join")?.querySelector("li [role=alert]")?.textContent).toContain("many times");
    await pressNamed("Take the invite back: Di");
    expect(alertText()).toBeNull();
  });

  it("says that the club itself couldn't be read, and reads its lists too when it is tried again", async () => {
    const clubId = await here.server.start("public");
    await join(clubId, bo);
    await organiser(clubId, bo);
    await open(clubId);
    await pressNamed("Change: Ana");
    const back = clubDown();
    await pressNamed("Stop running it: Ana");
    expect(alertText()).toContain("We couldn’t load this.");
    // The lists of an organiser are refused by now, and nobody is told so three times.
    expect([document.querySelectorAll('[role="alert"]').length, Object.keys(lists())]).toEqual([1, ["Who is in"]]);
    back();
    await act(async () => document.querySelector<HTMLButtonElement>('[aria-label="Try again: the club"]')!.click());
    await settle();
    expect([said("Who is in"), alertText(), lists(), buttons()]).toEqual(["You don’t run the club any more.", null, { "Who is in": "Ana Bo" }, []]);
  });

  it("doesn't read the lists of an organiser for somebody who has just stopped", async () => {
    const clubId = await here.server.start("public");
    await join(clubId, bo);
    await organiser(clubId, bo);
    await open(clubId);
    await pressNamed("Change: Ana");
    const release = holdBack(isRead("club"));
    await pressNamed("Stop running it: Ana");
    expect([said("Who is in"), alertText()]).toEqual(["You don’t run the club any more.", null]);
    await release();
    expect([said("Who is in"), alertText(), lists()]).toEqual(["You don’t run the club any more.", null, { "Who is in": "Ana Bo" }]);
  });

  it("takes the first tap after a return to the tab that moved nothing", async () => {
    const tapAfter = stopClock(), clubId = await here.server.start("request");
    await join(clubId, bo);
    await open(clubId);
    await tapAfter(5000, document.querySelector("h1")!);
    await comeBack();
    await tapAfter(100, named("Let in: Bo")!);
    expect(here.server.sent).toHaveLength(1);
  });

  it("keeps a list that didn't come in its place while it is read again, and the keyboard with it", async () => {
    const clubId = await here.server.start("request");
    await join(clubId, bo);
    const back = nothingComes();
    await open(clubId);
    back();
    await comeBack();
    // Only one list fails now.
    const real = fetch;
    vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => (url.includes("list=asked") ? noAnswer() : real(url, init)));
    await cleanup();
    await open(clubId);
    vi.stubGlobal("fetch", real);
    const release = holdBack(isRead("people"));
    const again = document.querySelector<HTMLButtonElement>('[aria-label="Try again: Asking to join"]')!;
    await act(async () => { again.focus(); again.click(); });
    await settle();
    expect([said("Asking to join"), focused()]).toEqual(["Loading…", "Asking to join"]);
    await release();
    expect([lists()["Asking to join"], focused()]).toEqual(["Bo", "Asking to join"]);
  });

  it("leaves out a list that turns out to be empty", async () => {
    const clubId = await here.server.start("request"), real = fetch;
    vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => (url.includes("list=asked") ? noAnswer() : real(url, init)));
    await open(clubId);
    vi.stubGlobal("fetch", real);
    await act(async () => document.querySelector<HTMLButtonElement>('[aria-label="Try again: Asking to join"]')!.click());
    await settle();
    expect(section("Asking to join")).toBeUndefined();
  });

  it("keeps the keyboard's place when only the list was read again and a box went with it", async () => {
    const clubId = await here.server.start("public");
    await join(clubId, bo);
    await open(clubId);
    await pressNamed("Change: Bo");
    await here.server.run(bo, { kind: "leave_club", clubId });
    const release = holdBack(isRead("people"));
    await comeBack();
    await release();
    expect([lists()["Who is in"], focused()?.startsWith("Who is in")]).toEqual(["Ana", true]);
  });

  it("shows only who is in until it is known that anybody asks, is invited or is out", async () => {
    const clubId = await here.server.start("request");
    await join(clubId, bo);
    const release = holdBack(isRead("people"));
    await open(clubId);
    expect([Object.keys(lists()), said("Who is in")]).toEqual([["Who is in"], "Loading…"]);
    await release();
    expect(Object.keys(lists())).toEqual(["Asking to join", "Who is in"]);
  });

  it("brings the lists back too when the club is read again after nothing came", async () => {
    const clubId = await here.server.start("request");
    await join(clubId, bo);
    await open(clubId);
    const back = nothingComes();
    // The account is known, so only what the page shows of the club fails.
    vi.stubGlobal("fetch", ((lost) => async (url: string, init?: RequestInit) => (url === "/api/pilot/account" ? Response.json({ accountId: ana, email: null }) : lost(url, init)))(fetch));
    await comeBack();
    expect(document.querySelectorAll('[role="alert"]').length).toBeGreaterThan(1);
    back();
    const again = document.querySelector<HTMLButtonElement>('[aria-label="Try again: the club"]')!;
    await act(async () => { again.focus(); again.click(); });
    await settle();
    expect([alertText(), lists(), focused(), document.activeElement?.getAttribute("tabindex")]).toEqual([null, { "Asking to join": "Bo", "Who is in": "Ana" }, "Members", "-1"]);
  });

  it("doesn't take a tap for a button that a notice about the club has just moved there", async () => {
    const tapAfter = stopClock(), clubId = await here.server.start("request"), real = fetch;
    await join(clubId, bo);
    await open(clubId);
    await tapAfter(5000, document.querySelector("h1")!);
    vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => (url.includes("view=club&") ? noAnswer() : real(url, init)));
    await comeBack();
    expect(alertText()).toContain("We couldn’t load this.");
    vi.stubGlobal("fetch", real);
    await tapAfter(200, named("Let in: Bo")!);
    expect(here.server.sent).toEqual([]);
  });

  it.each(["people", "club"] as const)("keeps the keyboard on the page when a list goes with whoever was on it, also when the last answer is that of the %s", async (last) => {
    const clubId = await here.server.start("public");
    await here.server.run(ana, { kind: "admit_person", clubId, memberId: member(bo), from: "none" });
    await open(clubId);
    await act(async () => named("Take the invite back: Bo")!.focus());
    await join(clubId, bo);
    const release = holdBack(last === "club" ? (url) => url.includes("view=club&") : isRead("people"));
    await comeBack();
    await release();
    expect([section("Invited"), document.activeElement?.querySelector("h1")?.textContent, document.activeElement === document.body]).toEqual([undefined, "Members", false]);
  });

  it("says that the role is gone also to somebody who was just told something else", async () => {
    const clubId = await here.server.start("request");
    await join(clubId, cy);
    await here.server.run(ana, { kind: "admit_person", clubId, memberId: member(bo), from: "none" });
    await join(clubId, bo);
    await organiser(clubId, bo);
    here.server.signedIn = bo;
    await open(clubId);
    const real = fetch;
    vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => (url.includes("view=club&") ? noAnswer() : real(url, init)));
    await pressNamed("Let in: Cy");
    vi.stubGlobal("fetch", real);
    await byAna(clubId, { kind: "set_role", role: "member" });
    await act(async () => document.querySelector<HTMLButtonElement>('[aria-label="Try again: the club"]')!.click());
    await settle();
    expect([Object.keys(lists()), document.body.textContent?.includes("You don’t run this club any more")]).toEqual([["Who is in"], true]);
  });

  it("goes on at the reason when the whole club goes", async () => {
    const clubId = await here.server.start("private");
    for (const who of [bo, cy]) await here.server.run(ana, { kind: "admit_person", clubId, memberId: member(who), from: "none" });
    await join(clubId, bo);
    await organiser(clubId, bo);
    here.server.signedIn = bo;
    await open(clubId);
    await here.server.run(ana, { kind: "set_role", clubId, memberId: member(bo), role: "member" }, { kind: "remove_person", clubId, memberId: member(bo), from: "member" });
    await act(async () => named("Take the invite back: Cy")!.focus());
    await pressNamed("Take the invite back: Cy");
    expect([document.querySelector("h1")?.textContent, focused()]).toEqual(["Club", "We can't find that club. It may be private, closed or taken down."]);
  });

  it("doesn't open a box again for somebody who left and came back", async () => {
    const clubId = await here.server.start("public");
    await join(clubId, bo);
    await open(clubId);
    await pressNamed("Change: Bo");
    await here.server.run(bo, { kind: "leave_club", clubId });
    await comeBack();
    await here.server.run(bo, { kind: "join_club", clubId });
    await comeBack();
    expect([lists()["Who is in"], button("Put out")]).toEqual(["Ana Bo", undefined]);
  });

  it("keeps the keyboard's place when the list that had it goes", async () => {
    const clubId = await here.server.start("request"), page = () => (document.activeElement === document.body ? null : document.activeElement?.querySelector("h1")?.textContent);
    await join(clubId, bo);
    await open(clubId);
    await act(async () => named("Let in: Bo")!.focus());
    await pressNamed("Let in: Bo");
    expect(focused()).toBe("Asking to join");
    await comeBack();
    expect([section("Asking to join"), page()]).toEqual([undefined, "Members"]);
  });

  it("offers nobody an invite to a closed club", async () => {
    const clubId = await here.server.start("public");
    await here.server.run(ana, { kind: "close_club", clubId });
    await open(clubId);
    expect([lists(), document.querySelector("form")]).toEqual([{ "Who is in": "Ana" }, null]);
  });
});
