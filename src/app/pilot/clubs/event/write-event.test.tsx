import { act } from "react";
import { describe, expect, it, vi } from "vitest";

import type { EventsRead } from "@/domains/pilot/clubs/port";
import { cleanup, mount } from "@/test/render";

import { beforeWords, field, follow, leave, openFields, organiserToo, type, went } from "../club/form-test-helpers";
import { ClubScreen } from "../club/club-screen";
import { alertText, ana, bo, button, comeBack, cy, focused, goTo, holdBack, isCommand, link, press, refusal, said, section, settle, signIn, uuid } from "../clubs-test-helpers";
import { EventScreen } from "./event-screen";
import { details, eachTastingTest, HOUR } from "./event-test-helpers";

vi.mock("next/navigation", async () => (await import("../clubs-test-helpers")).navigation);
const here = eachTastingTest();

async function open(query: string) {
  goTo(`/pilot/clubs/event?${query}`);
  const page = await mount(<main><EventScreen /></main>);
  await settle();
  return page;
}
const plan = (clubId: string) => open(`club=${clubId}`), edit = (eventId: string) => open(`id=${eventId}&show=edit`);
const title = () => document.querySelector("h1")?.textContent;
const tick = (name: string, value: string, checked = true) => act(async () => { const box = document.querySelector<HTMLInputElement>(`[name="${name}"][value="${value}"]`)!; box.checked = checked; box.dispatchEvent(new Event("input", { bubbles: true })); });
const wrong = () => [...document.querySelectorAll('form [aria-invalid="true"]')].map((one) => one.getAttribute("name"));
async function stored(eventId: string): Promise<EventsRead<"event">> {
  const answer = await here.server.clubs.tastingsAs(ana).read({ view: "event", eventId });
  if (!answer.ok) throw new Error(answer.refusal);
  return answer.value;
}
const planned = async (clubId: string) => {
  const answer = await here.server.clubs.tastingsAs(ana).read({ view: "club_events", clubId, when: "coming" });
  return answer.ok ? answer.value.rows.map(({ title: name }) => name) : [];
};
function fill() {
  type("title", " Six reds ");
  type("startsLocal", "2026-12-27T19:00");
  type("timeZone", "Europe/Lisbon");
}

describe("planning a tasting", () => {
  it("is offered to an organiser on the club's page, and to nobody else", async () => {
    const clubId = await here.server.start("public");
    await here.server.run(bo, { kind: "join_club", clubId });
    goTo(`/pilot/clubs/club?id=${clubId}`);
    await mount(<ClubScreen />);
    await settle();
    expect([section("Tastings") === undefined, link("Plan a tasting")]).toEqual([false, null]);
    await signIn(here.server, ana);
    expect(link("Plan a tasting")?.getAttribute("href")).toBe(`/pilot/clubs/event?club=${clubId}`);
    await here.server.run(ana, { kind: "close_club", clubId });
    await comeBack();
    expect(link("Plan a tasting")).toBeNull();
  });

  it("saves what was typed, and goes to the new tasting", async () => {
    here.server.signedIn = ana;
    const clubId = await here.server.start("public");
    await plan(clubId);
    expect([title(), field("area").value, field("minutes").value]).toEqual(["Plan a tasting", "Porto", "120"]);
    fill();
    type("seats", "12");
    type("address", "12 Example Street");
    type("minutes", "90");
    await tick("audience", "club");
    await tick("blind", "on");
    await press("Plan the tasting");
    const { eventId } = here.server.sent.at(-1)!.command as unknown as { eventId?: string }, [to] = went(), id = to.split("id=")[1];
    expect([eventId, to]).toEqual([undefined, `replace /pilot/clubs/event?id=${id}`]);
    expect(await stored(id)).toMatchObject({
      title: "Six reds", about: null, area: "Porto", address: "12 Example Street", seats: 12, audience: "club", blind: true,
      time: { startsLocal: "2026-12-27T19:00", endsLocal: "2026-12-27T20:30", timeZone: "Europe/Lisbon" },
    });
  });

  it("says so on the page of the new one", async () => {
    here.server.signedIn = ana;
    follow();
    await plan(await here.server.start("public"));
    expect(document.querySelector("main")?.textContent).toContain("You add the wines afterwards.");
    fill();
    await press("Plan the tasting");
    expect([title(), said(), focused(), link("Change the tasting") === null, link("Add wines") === null]).toEqual(["Six reds", "The tasting is planned.", "The tasting is planned.", false, false]);
    await comeBack();
    expect(said()).toBe("");
  });

  it("says at each field what is missing, and sends nothing", async () => {
    here.server.signedIn = ana;
    await plan(await here.server.start("public"));
    type("timeZone", "");
    type("seats", "none");
    await press("Plan the tasting");
    expect([wrong(), (document.activeElement as HTMLInputElement).name, here.server.sent]).toEqual([["title", "startsLocal", "timeZone", "seats"], "title", []]);
    expect(alertText()).toBe("Give the tasting a name. Choose the day and the time. Choose the place whose clock that is. Type a number from 1 to 500, or leave it empty.");
  });

  it("keeps the words when the time has passed", async () => {
    here.server.signedIn = ana;
    const clubId = await here.server.start("public");
    await plan(clubId);
    fill();
    type("startsLocal", "2026-12-25T19:00");
    await press("Plan the tasting");
    expect([alertText(), field("title").value, await planned(clubId)]).toEqual(["That time has passed. Choose a later one.", " Six reds ", []]);
    type("startsLocal", "2026-12-27T19:00");
    await press("Plan the tasting");
    expect(await planned(clubId)).toEqual(["Six reds"]);
  });

  it("plans one and not two when the answer gets lost", async () => {
    here.server.signedIn = ana;
    const clubId = await here.server.start("public");
    await plan(clubId);
    fill();
    here.server.next = ["saved but lost"];
    await press("Plan the tasting");
    expect([alertText()?.startsWith("We didn’t get a clear answer"), openFields()]).toEqual([true, []]);
    await press("Send it again");
    expect([await planned(clubId), went().length]).toEqual([["Six reds"], 1]);
  });

  it("asks before typed words are lost, and has them for whoever comes back with the browser's own button", async () => {
    here.server.signedIn = ana;
    const clubId = await here.server.start("public");
    await plan(clubId);
    fill();
    expect(await leave()).toBe(false);
    expect(focused()).toBe("What you typed isn’t saved. It goes if you leave this page.");
    await press("Stay here");
    await cleanup();
    await plan(clubId);
    expect([beforeWords(), field("title").value, field("timeZone").value]).toEqual(["You typed these words before.", " Six reds ", "Europe/Lisbon"]);
    await press("Start with an empty form");
    expect([field("title").value, field("area").value]).toEqual(["", "Porto"]);
  });

  it("says who can, before anybody types", async () => {
    const clubId = await here.server.start("public");
    await plan(clubId);
    expect([document.querySelector("form"), document.querySelector("main")?.textContent]).toEqual([null, "Plan a tastingOnly an organiser of this club can plan a tasting.Back to the club"]);
    await signIn(here.server, null);
    expect(document.querySelector("main")?.textContent).toBe("Plan a tastingSign in to plan a tasting.Sign in");
    await here.server.run(ana, { kind: "close_club", clubId });
    await signIn(here.server, ana);
    expect(document.querySelector("main")?.textContent).toContain("This club is closed, so nobody can plan a tasting any more.");
  });
});

describe("changing a tasting", () => {
  it("shows what is stored, saves the change and says so on its page", async () => {
    here.server.signedIn = ana;
    follow();
    const { eventId } = await here.tasting({ minutes: 100, audience: "club" });
    await edit(eventId);
    expect(["title", "about", "startsLocal", "timeZone", "minutes", "seats", "area", "address"].map((name) => field(name).value))
      .toEqual([details.title, details.about, details.startsLocal, details.timeZone, "100", "2", details.area, details.address]);
    expect([document.querySelector<HTMLInputElement>('[name="audience"]:checked')?.value, document.querySelector<HTMLInputElement>('[name="blind"]')?.checked]).toEqual(["club", false]);
    type("title", "Seven reds");
    type("seats", "");
    await press("Save");
    expect([title(), said(), focused()]).toEqual(["Seven reds", "Your changes are saved.", "Your changes are saved."]);
    expect(link("Change the tasting")).not.toBeNull();
    expect(await stored(eventId)).toMatchObject({ title: "Seven reds", seats: null, blind: false, audience: "club", time: { endsLocal: "2026-12-27T20:40" } });
  });

  it("goes back without sending anything when nothing changed", async () => {
    here.server.signedIn = ana;
    const { eventId } = await here.tasting();
    await edit(eventId);
    await press("Save");
    expect([went(), here.server.sent]).toEqual([[`replace /pilot/clubs/event?id=${eventId}`], []]);
  });

  it("doesn't write over what another organiser saved", async () => {
    here.server.signedIn = ana;
    const { clubId, eventId } = await here.tasting();
    await organiserToo(here.server, clubId);
    await edit(eventId);
    type("title", "Mine");
    await here.server.plan(bo, { kind: "save_event", eventId, expectedVersion: 1, ...details, title: "Theirs" });
    await press("Save");
    expect([alertText(), button("Save").disabled, field("title").value]).toEqual(["This tasting changed after you opened it, so this can’t be saved. Copy what you want to keep, then open the newest version.", true, "Mine"]);
    await press("Open the newest version");
    expect([field("title").value, said()]).toEqual(["Theirs", "This is the newest version."]);
  });

  it("stops once it has started or is cancelled, and for somebody who doesn't run it", async () => {
    here.server.signedIn = ana;
    const { eventId } = await here.tasting({}, bo);
    await edit(eventId);
    await here.server.plan(ana, { kind: "cancel_event", eventId });
    await comeBack();
    expect(alertText()).toBe("This tasting is cancelled now, so this can’t be saved. Copy what you want to keep.");
    await signIn(here.server, bo);
    expect(document.querySelector("main")?.textContent).toBe("Change the tastingYou can’t change this tasting now.Back to the tasting");
  });

  it.each([
    ["edit", "You were signed out. Sign in again, and the words you typed are here."],
    ["wines", "You were signed out. Sign in again, then check the list. What you changed may not be saved."],
  ])("says what is left of it when the sign-in ended: %s", async (show, words) => {
    here.server.signedIn = ana;
    const { eventId } = await here.tasting();
    await here.pour(eventId);
    await open(`id=${eventId}&show=${show}`);
    here.server.signedIn = null;
    await comeBack();
    expect(alertText()).toBe(words);
  });

  it("says that more people are coming than there would be seats", async () => {
    here.server.signedIn = ana;
    const { eventId } = await here.tasting({}, bo, cy);
    for (const who of [bo, cy]) await here.server.plan(who, { kind: "answer_event", eventId, coming: true });
    await edit(eventId);
    type("seats", "1");
    await press("Save");
    expect([alertText(), field("seats").value]).toEqual(["More people are coming than that. Nothing was saved.", "1"]);
  });
});

describe("running a tasting", () => {
  const box = () => document.querySelector('section[aria-label="Run this tasting"]')?.textContent ?? null;

  it("offers a change until it starts, and a cancel until it ends, to organisers alone", async () => {
    const { eventId } = await here.tasting({}, bo);
    await open(`id=${eventId}`);
    expect(box()).toBeNull();
    await signIn(here.server, ana);
    expect([box(), link("Change the tasting")?.getAttribute("href")]).toEqual(["You run this tastingChange the tastingCancel the tasting", `/pilot/clubs/event?id=${eventId}&show=edit`]);
    here.server.time.now += 32 * HOUR;
    await comeBack();
    expect(box()).toBe("You run this tastingCancel the tasting");
    here.server.time.now += 2 * HOUR;
    await comeBack();
    expect(box()).toBeNull();
  });

  it("asks before it cancels, and says so", async () => {
    here.server.signedIn = ana;
    const { eventId } = await here.tasting();
    await open(`id=${eventId}`);
    await press("Cancel the tasting");
    expect(focused()).toBe("Cancel this tasting? It can’t be undone. Everyone who is coming or waits gets a notice.");
    await press("Keep it");
    expect([focused(), (await stored(eventId)).state]).toEqual(["Cancel the tasting", "planned"]);
    await press("Cancel the tasting");
    const answer = holdBack(isCommand);
    await press("Cancel it");
    expect(button("Cancelling…")).toBeDefined();
    await answer();
    expect([said(), focused(), box(), (await stored(eventId)).state]).toEqual(["The tasting is cancelled.", "The tasting is cancelled.", null, "cancelled"]);
  });

  it("says that a cancel shows the covered wines, once it has started", async () => {
    here.server.signedIn = ana;
    const { eventId } = await here.tasting({ blind: true }), QUESTION = "Cancel this tasting? It can’t be undone. Everyone who is coming or waits gets a notice.";
    await here.pour(eventId);
    await open(`id=${eventId}`);
    await press("Cancel the tasting");
    expect(focused()).toBe(QUESTION);
    here.server.time.now += 32 * HOUR;
    await comeBack();
    await press("Keep it");
    await press("Cancel the tasting");
    expect(focused()).toBe(`${QUESTION} Its covered wines are shown then to everyone who can see the tasting.`);
    await press("Cancel it");
    const wines = section("The wines")?.textContent;
    expect([wines?.includes("Covered"), wines?.includes("blind")]).toEqual([false, false]);
  });

  it("says beside the button why it didn't work", async () => {
    here.server.signedIn = ana;
    await open(`id=${(await here.tasting()).eventId}`);
    here.server.next = [refusal("SAFETY_SUSPENDED")];
    await press("Cancel the tasting");
    await press("Cancel it");
    expect(box()).toContain(alertText());
  });
});

it("leads nowhere without a tasting or a club", async () => {
  const page = await open("club=nowhere"), NOWHERE = "TastingThis link doesn’t lead to a tasting.All clubs";
  expect(page.textContent).toBe(NOWHERE);
  await act(async () => goTo(`/pilot/clubs/event?id=${uuid(5)}x`));
  expect(page.textContent).toBe(NOWHERE);
});
