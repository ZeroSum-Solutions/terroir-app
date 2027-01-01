import { act } from "react";
import { describe, expect, it, vi } from "vitest";

import type { EventsRead } from "@/domains/pilot/clubs/port";
import { cleanup, mount } from "@/test/render";

import { beforeWords, field, follow, leave, openFields, type, went } from "../club/form-test-helpers";
import { ClubScreen } from "../club/club-screen";
import { alertText, ana, bo, comeBack, focused, goTo, link, press, said, section, settle, signIn } from "../clubs-test-helpers";
import { EventScreen } from "./event-screen";
import { eachTastingTest } from "./event-test-helpers";

vi.mock("next/navigation", async () => (await import("../clubs-test-helpers")).navigation);
const here = eachTastingTest();

async function open(query: string) {
  goTo(`/pilot/clubs/event?${query}`);
  const page = await mount(<main><EventScreen /></main>);
  await settle();
  return page;
}
const plan = (clubId: string) => open(`club=${clubId}`);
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
    expect(document.querySelector("main")?.textContent).not.toContain("You add the wines");
    fill();
    await press("Plan the tasting");
    expect([title(), said(), focused()]).toEqual(["Six reds", "The tasting is planned.", "The tasting is planned."]);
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
