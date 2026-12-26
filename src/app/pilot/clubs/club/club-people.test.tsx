import { act } from "react";
import { describe, expect, it, vi } from "vitest";

import { cleanup, mount } from "@/test/render";

import {
  alertText, ana, bo, buttons, comeBack, crowd, cy, eachTest, focused, goTo, holdBack, isCommand, link, member, press, pressOn, section, settle,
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
const lists = () => Object.fromEntries([...document.querySelectorAll("section")].map((one) => [one.querySelector("h2")!.textContent, [...one.querySelectorAll("li bdi")].map((name) => name.textContent).join(" ")]));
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
});
