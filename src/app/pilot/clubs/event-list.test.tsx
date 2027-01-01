import { act } from "react";
import { describe, expect, it, vi } from "vitest";

import { mount } from "@/test/render";

import { ana, bo, button, comeBack, focused, goTo, isRead, holdBack, link, noAnswer, press, section, settle, stopClock } from "./clubs-test-helpers";
import { ClubScreen } from "./club/club-screen";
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
