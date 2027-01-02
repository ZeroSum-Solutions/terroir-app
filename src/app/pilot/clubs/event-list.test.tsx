import { act } from "react";
import { describe, expect, it, vi } from "vitest";

import { mount } from "@/test/render";

import { ana, bo, button, comeBack, cy, focused, goTo, holdBack, isRead, link, noAnswer, press, section, settle, signIn, stopClock } from "./clubs-test-helpers";
import { ClubScreen } from "./club/club-screen";
import { ClubsHome } from "./clubs-home";
import { details, eachTastingTest, HOUR } from "./event/event-test-helpers";

vi.mock("next/navigation", async () => (await import("./clubs-test-helpers")).navigation);
const here = eachTastingTest();

async function open(clubId: string) {
  goTo(`/pilot/clubs/club?id=${clubId}`);
  const page = await mount(<ClubScreen />);
  await settle();
  return page;
}
const tastings = () => section("Tastings")?.textContent;
const rows = () => [...section("Tastings")!.querySelectorAll("li")].map((one) => one.textContent);

describe("the tastings on a club's page", () => {
  it("lists what is still to come, soonest first, with the seats, and a way to each", async () => {
    const { clubId, eventId } = await here.tasting();
    await here.server.plan(ana, { kind: "plan_event", clubId, ...details, title: "Whites", startsLocal: "2026-12-27T12:00", area: null, seats: null });
    await open(clubId);
    expect(rows()).toEqual(["WhitesSun, Dec 27, 2026 · 12:00 PM0 people are coming", "Six reds from the DouroSun, Dec 27, 2026 · 7:00 PM · Ribeira0 of 2 seats taken"]);
    expect(link("Six reds")?.getAttribute("href")).toBe(`/pilot/clubs/event?id=${eventId}`);
  });

  it("shows those that are over after a press, and goes on there", async () => {
    const { clubId, eventId } = await here.tasting();
    await here.server.plan(ana, { kind: "cancel_event", eventId });
    await open(clubId);
    expect(rows()).toEqual(["Six reds from the DouroCancelled · Sun, Dec 27, 2026 · 7:00 PM · Ribeira"]);
    here.server.time.now += 40 * HOUR;
    await comeBack();
    expect(tastings()).toBe("TastingsNo tastings are planned.Show past tastings");
    await press("Show past tastings");
    expect([focused(), rows().length, button("Show past tastings")]).toEqual(["Past tastings", 1, undefined]);
    // A later read doesn't call the reader back.
    button("Report").focus();
    await comeBack();
    expect(focused()).toBe("Report");
  });

  it("says that there are none yet, and nothing while the tastings aren't ready", async () => {
    const clubId = await here.server.start("public");
    await open(clubId);
    await press("Show past tastings");
    expect(tastings()).toBe("TastingsNo tastings are planned.Past tastingsThere are no past tastings yet.");
    here.server.hasTastings = false;
    await comeBack();
    expect(section("Tastings")).toBeUndefined();
  });

  it("says of one that is over who had a seat", async () => {
    const { clubId, eventId } = await here.tasting({}, bo);
    await here.server.plan(bo, { kind: "answer_event", eventId, coming: true });
    here.server.time.now += 48 * HOUR;
    await open(clubId);
    await press("Show past tastings");
    expect(rows()).toEqual(["Six reds from the DouroSun, Dec 27, 2026 · 7:00 PM · Ribeira1 person had a seat"]);
  });

  it("comes with a place in the club", async () => {
    const { clubId } = await here.tasting({ audience: "club" });
    await open(clubId);
    expect(tastings()).toContain("No tastings are planned.");
    await press("Join this club");
    expect(rows()).toHaveLength(1);
  });

  it("leaves out for a stranger what is for the club", async () => {
    const { clubId } = await here.tasting({ audience: "club" });
    await open(clubId);
    expect(tastings()).toBe("TastingsNo tastings are planned.Show past tastings");
  });

  it("keeps the rows beside a read without an answer, and the rest of the page with them", async () => {
    const { clubId } = await here.tasting(), { server } = here;
    await open(clubId);
    const real = fetch as unknown as (url: string) => Promise<Response>;
    let isDown = true;
    vi.stubGlobal("fetch", (url: string) => (isDown && url.includes("view=club_events") ? Promise.resolve(noAnswer()) : real(url)));
    await comeBack();
    expect([rows().length, tastings()?.includes("We couldn’t load this.")]).toEqual([1, true]);
    isDown = false;
    await act(async () => { document.querySelector<HTMLElement>('[aria-label="Try again: tastings"]')!.click(); });
    await settle();
    expect([rows().length, tastings()?.includes("We couldn’t load this.")]).toEqual([1, false]);
    expect(server.signedIn).toBe(bo);
  });

  it("lets a tap that lands as the list comes do nothing", async () => {
    const { clubId } = await here.tasting(), tapAfter = stopClock(), answer = holdBack(isRead("club_events"));
    await open(clubId);
    expect(section("Tastings")).toBeUndefined();
    await answer();
    await tapAfter(100, button("Report"));
    expect(document.querySelector("dialog[open]")).toBeNull();
    await tapAfter(500, button("Report"));
    expect(document.querySelector("dialog")).not.toBeNull();
  });
});

describe("a person's own tastings on the clubs page", () => {
  const home = async () => { goTo("/pilot/clubs"); await mount(<ClubsHome />); await settle(); };
  const next = () => section("Your next tastings")?.textContent;
  const come = (who: string, eventId: string) => here.server.plan(who, { kind: "answer_event", eventId, coming: true });

  it("says where they have a seat and where they wait, and what is over behind a press", async () => {
    const { clubId, eventId } = await here.tasting({ seats: 1 }, bo, cy);
    await come(cy, eventId);
    await come(bo, eventId);
    const other = await here.server.plan(ana, { kind: "plan_event", clubId, ...details, title: "Whites", startsLocal: "2026-12-27T12:00" });
    await come(bo, other.eventId);
    await home();
    expect(next()).toBe("Your next tastingsWhitesSun, Dec 27, 2026 · 12:00 PM · Ribeira1 of 2 seats takenYou have a seatSix reds from the DouroSun, Dec 27, 2026 · 7:00 PM · Ribeira1 of 1 seat taken, 1 waitingYou’re waiting for a seat");
    here.server.time.now += 32 * HOUR;
    await comeBack();
    expect(next()).toMatch(/You didn’t get a seat$/);
    here.server.time.now += 16 * HOUR;
    await comeBack();
    expect(next()).toBeUndefined();
    await press("Show past tastings");
    expect([focused(), section("Your past tastings")?.querySelectorAll("li").length]).toEqual(["Past tastings", 2]);
    const past = section("Your past tastings")?.textContent;
    expect([past?.includes("You had a seat"), past?.includes("You didn’t get a seat"), past?.includes("You have a seat")]).toEqual([true, true, false]);
  });

  it("says of a cancelled one only that it is cancelled", async () => {
    const { eventId } = await here.tasting({}, bo);
    await come(bo, eventId);
    await here.server.plan(ana, { kind: "cancel_event", eventId });
    await home();
    expect(next()).toBe("Your next tastingsSix reds from the DouroCancelled · Sun, Dec 27, 2026 · 7:00 PM · Ribeira");
  });

  it("isn't there for a visitor, for somebody without a tasting, or before tastings are ready", async () => {
    await here.tasting();
    await home();
    expect([next(), button("Show past tastings") === undefined]).toEqual([undefined, false]);
    await signIn(here.server, null);
    expect([next(), button("Show past tastings")]).toEqual([undefined, undefined]);
    here.server.hasTastings = false;
    await signIn(here.server, bo);
    expect([next(), button("Show past tastings"), section("Find a club") === undefined]).toEqual([undefined, undefined, false]);
  });

  it("says once that there is no connection, and one press reads both lists again", async () => {
    const { eventId } = await here.tasting({}, bo);
    await come(bo, eventId);
    await home();
    const real = fetch;
    vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => (/view=(mine|my_events)/.test(url) ? noAnswer() : real(url, init)));
    await comeBack();
    expect([document.querySelectorAll('[role="alert"]').length, next()?.includes("Six reds")]).toEqual([1, true]);
    vi.stubGlobal("fetch", real);
    await press("Try again");
    expect([document.querySelectorAll('[role="alert"]').length, next()?.includes("Six reds")]).toEqual([0, true]);
  });
});
